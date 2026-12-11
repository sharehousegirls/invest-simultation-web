"""한국 시장 데이터 → data/kr/ (미국과 같은 형식)

- 종목: 네이버 증권 시가총액 순위로 코스피·코스닥 각 상위 100개(보통주만, 스팩 제외).
        KRX 정보데이터시스템은 2026년부터 로그인이 필요해 쓰지 않는다.
- 시세: Yahoo Finance (코스피 종목 .KS, 코스닥 종목 .KQ)
- 재무: 금융감독원 OpenDART (DART_API_KEY 필요)
    * 주요계정(fnlttMultiAcnt): 당기순이익·자본총계·부채총계, 사업보고서 기준, 2015 사업연도부터
    * 주식총수(stockTotqySttus): 보통주 발행주식수
    * 사업보고서는 보통 3월 말 제출 → 해당 연도 값은 다음 해 4월 1일부터 쓴 것으로 본다(미래 정보 차단)
"""
from __future__ import annotations

import datetime as dt
import io
import math
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_data as fd  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "kr"
UNIVERSE = ROOT / "data" / "universe_kr.csv"  # code,name,market (자동 갱신, 실패 시 사용)
DART = "https://opendart.fss.or.kr/api/"
FIRST_FUND_YEAR = 2015
UA_BROWSER = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}

# 비교·자산배분용 자산 (키: 화면에 쓰는 코드, 값: (Yahoo 티커, 이름))
ASSETS = {
    "KODEX200": ("069500.KS", "KODEX 200 (코스피200)"),
    "KOSPI": ("^KS11", "코스피 지수(배당 제외)"),
    "KOSDAQ": ("^KQ11", "코스닥 지수(배당 제외)"),
    "KQ150": ("229200.KS", "KODEX 코스닥150 (2015~)"),
    "KTB10": ("148070.KS", "KOSEF 국고채10년 (2011~)"),
    "GOLD": ("132030.KS", "KODEX 골드선물 (2010~)"),
    "USDKRW": ("KRW=X", "달러/원 환율"),
}
DIAG: dict = {"dart_calls": 0, "dart_status": {}, "errors": []}


def dart(path: str, **params):
    import requests

    params["crtfc_key"] = os.environ["DART_API_KEY"]
    for attempt in range(4):
        try:
            r = requests.get(DART + path, params=params, timeout=60)
            DIAG["dart_calls"] += 1
            if path.endswith(".json"):
                j = r.json()
                st = j.get("status", "?")
                DIAG["dart_status"][st] = DIAG["dart_status"].get(st, 0) + 1
                if st == "020":  # 요청 제한
                    time.sleep(30 * (attempt + 1))
                    continue
                return j if st == "000" else None
            return r.content
        except Exception as e:
            if len(DIAG["errors"]) < 5:
                DIAG["errors"].append(f"{path} {type(e).__name__}: {e}"[:200])
            time.sleep(3 * (attempt + 1))
    return None


def to_num(v) -> float:
    try:
        s = str(v).replace(",", "").strip()
        return float(s) if s not in ("", "-") else math.nan
    except ValueError:
        return math.nan


# ---------------------------------------------------------------- 종목 선정
def naver_top(sosok: int, n: int = 100) -> list[tuple[str, str]]:
    """네이버 증권 시가총액 순위 (sosok 0=코스피, 1=코스닥). 보통주만."""
    import requests

    out: list[tuple[str, str]] = []
    for page in range(1, 8):
        html = requests.get("https://finance.naver.com/sise/sise_market_sum.naver",
                            params={"sosok": sosok, "page": page}, headers=UA_BROWSER, timeout=30).content.decode("euc-kr", "ignore")
        for code, name in re.findall(r'href="/item/main\.naver\?code=(\d{6})"[^>]*class="tltle"[^>]*>([^<]+)<', html):
            if code.endswith("0") and "스팩" not in name and code not in [c for c, _ in out]:
                out.append((code, name.strip()))
        if len(out) >= n:
            break
        time.sleep(0.5)
    return out[:n]


def naver_api_top(market: str, n: int = 100) -> list[tuple[str, str]]:
    """네이버 모바일 증권 JSON (시가총액 순). market: KOSPI | KOSDAQ"""
    import requests

    out: list[tuple[str, str]] = []
    for page in range(1, 4):
        r = requests.get(f"https://m.stock.naver.com/api/stocks/marketValue/{market}",
                         params={"page": page, "pageSize": 100}, headers=UA_BROWSER, timeout=30)
        DIAG.setdefault("naver_api", []).append(f"{market} p{page} HTTP {r.status_code}")
        j = r.json()
        items = j.get("stocks") if isinstance(j, dict) else j
        for it in items or []:
            code, name = str(it.get("itemCode", "")), str(it.get("stockName", "")).strip()
            kind = str(it.get("stockEndType", "stock")).lower()
            if len(code) == 6 and code.endswith("0") and kind == "stock" and "스팩" not in name and code not in [c for c, _ in out]:
                out.append((code, name))
        if len(out) >= n or not items:
            break
        time.sleep(0.5)
    return out[:n]


def kr_universe() -> list[tuple[str, str, str]]:
    for label, fn in (("naver_api", lambda: [(c, n, "KOSPI") for c, n in naver_api_top("KOSPI")] + [(c, n, "KOSDAQ") for c, n in naver_api_top("KOSDAQ")]),
                      ("naver_html", lambda: [(c, n, "KOSPI") for c, n in naver_top(0)] + [(c, n, "KOSDAQ") for c, n in naver_top(1)])):
        try:
            rows = fn()
            print(f"  {label}: {len(rows)}개")
            if len(rows) >= 150:
                UNIVERSE.write_text("code,name,market\n" + "\n".join(f"{c},{n.replace(',', ' ')},{m}" for c, n, m in rows) + "\n")
                return rows
        except Exception as e:
            print(f"  {label} 실패: {type(e).__name__}: {e}", file=sys.stderr)
    if not UNIVERSE.exists():
        return []
    return [tuple(l.split(",")[:3]) for l in UNIVERSE.read_text().splitlines()[1:] if l.strip()]


# ---------------------------------------------------------------- DART 재무
def corp_codes() -> dict[str, str]:
    """종목코드 → DART 고유번호"""
    raw = dart("corpCode.xml")
    if not raw or raw[:2] != b"PK":
        return {}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        root = ET.fromstring(z.read(z.namelist()[0]))
    m = {}
    for el in root.iter("list"):
        sc = (el.findtext("stock_code") or "").strip()
        if sc:
            m[sc] = el.findtext("corp_code").strip()
    return m


def parse_multi(rows: list[dict]) -> dict[str, dict[str, float]]:
    """fnlttMultiAcnt 응답 → {corp_code: {ni, eq, li}}. 연결(CFS) 우선, 없으면 개별(OFS)."""
    acc = {"ni": ("당기순이익",), "eq": ("자본총계",), "li": ("부채총계",)}
    out: dict[str, dict] = {}
    for fs in ("OFS", "CFS"):  # CFS가 나중에 덮어써서 우선
        for r in rows:
            if r.get("fs_div") != fs:
                continue
            name = re.sub(r"\s", "", r.get("account_nm", ""))
            for k, keys in acc.items():
                if any(name.startswith(x) for x in keys):
                    v = to_num(r.get("thstrm_amount"))
                    if v == v:
                        out.setdefault(r["corp_code"], {}).setdefault(fs, {})[k] = v
    return {c: (d.get("CFS") or d.get("OFS")) for c, d in out.items()}


def common_shares(rows: list[dict]) -> float:
    """stockTotqySttus → 보통주 발행주식수"""
    for key in ("보통주", "합계"):
        for r in rows:
            if key in str(r.get("se", "")):
                v = to_num(r.get("istc_totqy"))
                if v == v and v > 0:
                    return v
    return math.nan


def avail(year: int) -> str:
    return f"{year + 1}-04-01"


# ---------------------------------------------------------------- 실행
def main() -> int:
    if not os.environ.get("DART_API_KEY"):
        print("DART_API_KEY가 없어 한국 데이터를 건너뜁니다")
        return 0
    today = dt.date.today()
    cur = f"{today.year:04d}-{today.month:02d}"
    uni = kr_universe()
    if not uni:
        print("한국 종목 목록을 만들지 못했습니다", file=sys.stderr)
        return 1
    print(f"한국 종목 {len(uni)}개")
    ytk = {c: c + (".KS" if m == "KOSPI" else ".KQ") for c, _, m in uni}
    daily = fd.download_prices([v[0] for v in ASSETS.values()] + list(ytk.values()))

    if ASSETS["KODEX200"][0] not in daily:
        print("KODEX 200 시세가 없어 중단", file=sys.stderr)
        return 1
    base = fd.monthly_px(daily[ASSETS["KODEX200"][0]])[0]
    months = [m for m in base.index if fd.FIRST_MONTH <= m < cur]
    asset_px = {k: fd.monthly_px(daily[y])[0] for k, (y, _) in ASSETS.items() if y in daily}
    asset_px["CASH"] = pd.Series({m: 100.0 for m in months})  # 현금(수익 0%)
    anames = {k: n for k, (_, n) in ASSETS.items() if k in asset_px}
    anames["CASH"] = "현금 (수익 0%)"

    # DART: 고유번호, 연도별 주요계정(100개씩), 주식수
    cmap = corp_codes()
    DIAG["corp_codes"] = len(cmap)
    codes = {c: cmap[c] for c, _, _ in uni if c in cmap}
    ni = {c: [] for c in codes}; eq = {c: [] for c in codes}; li = {c: [] for c in codes}; sh = {c: [] for c in codes}
    years = list(range(FIRST_FUND_YEAR, today.year))
    inv = {v: k for k, v in codes.items()}
    cc = list(codes.values())
    for y in years:
        for i in range(0, len(cc), 100):
            j = dart("fnlttMultiAcnt.json", corp_code=",".join(cc[i:i + 100]), bsns_year=y, reprt_code="11011")
            time.sleep(0.2)
            for corp, d in parse_multi((j or {}).get("list", [])).items():
                c = inv.get(corp)
                if not c:
                    continue
                end = f"{y}-12-31"
                if "ni" in d: ni[c].append((avail(y), end, d["ni"]))
                if "eq" in d: eq[c].append((avail(y), end, d["eq"]))
                if "li" in d: li[c].append((avail(y), end, d["li"]))
        for c, corp in codes.items():
            j = dart("stockTotqySttus.json", corp_code=corp, bsns_year=y, reprt_code="11011")
            time.sleep(0.1)
            v = common_shares((j or {}).get("list", []))
            if v == v:
                sh[c].append((avail(y), f"{y}-12-31", v))
        print(f"  {y}년 재무 완료 (DART 호출 누적 {DIAG['dart_calls']})")

    stocks = {}
    for c, name, mkt in uni:
        t = ytk[c]
        if t not in daily:
            continue
        adj, raw = fd.monthly_px(daily[t])
        px = [fd.rnd(adj.get(m), 2) for m in months]
        if sum(v is not None for v in px) < 13:
            continue
        if c in codes:
            f = fd.metrics(sorted(ni[c]), sorted(eq[c]), sorted(li[c]), sorted(sh[c]), months, raw,
                           splits=fd.split_events(daily[t]))
        else:
            f = {k: [None] * len(months) for k in fd.FIELDS}
        stocks[c] = {"n": name, "s": mkt, "px": px, **{k: [fd.rnd(v, nd) for v in f[k]] for k, nd in fd.FIELDS.items()}}

    nf = sum(any(v is not None for v in x["per"]) for x in stocks.values())
    print(f"재무 데이터가 있는 종목: {nf}/{len(stocks)}")
    meta = {"price_source": "Yahoo Finance", "fundamental_source": "OpenDART",
            "universe": "코스피·코스닥 시가총액 상위 각 100 (현재 기준)", "currency": "KRW",
            "diag": {**DIAG, "with_fundamentals": nf, "stocks": len(stocks)}}
    fd.write_split(months, asset_px, stocks, meta, out_dir=OUT_DIR, anames=anames)
    return 0


if __name__ == "__main__":
    sys.exit(main())
