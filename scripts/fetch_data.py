"""시세·재무 데이터를 모아 data/market.json 을 만든다.

- 시세: Yahoo Finance(yfinance) 일간 데이터 → 월말 값
    * 수익률 계산용: 배당·분할 반영 수정주가(Adj Close)
    * 시가총액 계산용: 분할 이전 실제 주가(원주가)
- 재무: SEC EDGAR XBRL companyfacts (무료, API 키 없음)
    * 연간 순이익(10-K), 자본총계, 발행주식수를 '공시일' 기준으로 사용 → 미래 정보 사용 없음
    * PER = 시가총액 / 최근 연간 순이익, PBR = 시가총액 / 최근 자본총계

GitHub Actions에서 매달 자동 실행된다. 로컬 실행: python scripts/fetch_data.py
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import sys
import time
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "us"
UNIVERSE = ROOT / "data" / "universe_us.csv"  # ticker,name,sector (자동 갱신, 실패 시 이 파일 사용)
MULTI_CLASS = {"BRK-B", "BF-B"}
FIELDS = {"per": 2, "pbr": 3, "roe": 1, "bps": 2, "eps": 2, "debt": 1, "cap": 2, "dy": 2}  # 필드: 소수 자리

ETFS = ["SPY", "QQQ", "EFA", "EEM", "VNQ", "TLT", "IEF", "SHY", "GLD", "DBC"]
FIRST_MONTH = "2006-12"  # 모든 ETF가 상장된 이후(DBC 2006년 2월 상장)
DOWNLOAD_START = "2006-11-01"
SEC_UA = os.environ.get("SEC_USER_AGENT") or "invest-simulation-web sharehousegirls@users.noreply.github.com"


# ---------------------------------------------------------------- 시세
def to_monthly(daily: pd.DataFrame) -> pd.DataFrame:
    """일간 데이터 → 월말(해당 월 마지막 거래일) 값. 인덱스는 'YYYY-MM' 문자열."""
    daily = daily.sort_index()
    m = daily.groupby(daily.index.to_period("M")).last()
    m.index = m.index.astype(str)
    return m


def split_factor(splits: pd.Series) -> pd.Series:
    """각 날짜 이후에 일어난 분할 비율의 곱. 분할 반영 종가 × 이 값 = 당시 실제 주가."""
    s = splits.fillna(0).astype(float)
    s = s.where(s > 0, 1.0)
    after = s[::-1].cumprod()[::-1].shift(-1).fillna(1.0)
    return after


def download_prices(tickers: list[str]) -> dict[str, pd.DataFrame]:
    """티커별 일간 DataFrame(Adj Close, Close, Stock Splits)을 돌려준다."""
    import yfinance as yf

    # 여러 스레드가 yfinance 내부 캐시(sqlite)를 동시에 쓰면 'database is locked'가 나므로
    # 캐시를 임시 폴더로 옮기고 스레드 없이 받는다. 실패한 종목은 하나씩 다시 받는다.
    try:
        import tempfile
        yf.set_tz_cache_location(tempfile.mkdtemp(prefix="yf-cache-"))
    except Exception:
        pass

    def grab(chunk: list[str]) -> dict[str, pd.DataFrame]:
        got: dict[str, pd.DataFrame] = {}
        try:
            df = yf.download(chunk, start=DOWNLOAD_START, auto_adjust=False, actions=True,
                             progress=False, threads=False, group_by="ticker")
        except Exception as e:
            print(f"  download error {chunk[:3]}...: {e}", file=sys.stderr)
            return got
        if df is None or df.empty:
            return got
        for t in chunk:
            try:
                sub = df[t] if isinstance(df.columns, pd.MultiIndex) else df
                for col in ("Stock Splits", "Dividends"):
                    if col not in sub:
                        sub = sub.assign(**{col: 0.0})
                sub = sub[["Adj Close", "Close", "Stock Splits", "Dividends"]].dropna(subset=["Adj Close", "Close"])
                if len(sub):
                    got[t] = sub
            except KeyError:
                pass
        return got

    out: dict[str, pd.DataFrame] = {}
    for i in range(0, len(tickers), 20):
        out.update(grab(tickers[i:i + 20]))
        time.sleep(1)
    for attempt in range(3):
        missing = [t for t in tickers if t not in out]
        if not missing:
            break
        print(f"  retry {attempt + 1}: {missing}", file=sys.stderr)
        time.sleep(5 * (attempt + 1))
        for t in missing:
            out.update(grab([t]))
            time.sleep(1)
    for t in tickers:
        if t not in out:
            print(f"  no price data: {t}", file=sys.stderr)
    return out


def monthly_dy(daily: pd.DataFrame, months: list[str]) -> list:
    """월말 배당수익률(%) = 최근 12개월 주당 배당 합 / 월말 종가. Yahoo의 배당과 종가는 둘 다 분할 반영 기준."""
    if "Dividends" not in daily:
        return [None] * len(months)
    div = daily["Dividends"].fillna(0)
    close = daily["Close"]
    out = []
    for ym in months:
        end = pd.Timestamp(month_end(ym))
        c = close[close.index <= end]
        if not len(c) or c.index[-1] < end - pd.Timedelta(days=10):
            out.append(None)
            continue
        d = div[(div.index > end - pd.Timedelta(days=365)) & (div.index <= end)].sum()
        out.append(rnd(d / c.iloc[-1] * 100, 2) if c.iloc[-1] > 0 else None)
    return out


def monthly_px(daily: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
    """(월말 수정주가, 월말 원주가)"""
    d = daily.copy()
    d["Raw"] = d["Close"] * split_factor(d["Stock Splits"])
    m = to_monthly(d[["Adj Close", "Raw"]])
    return m["Adj Close"], m["Raw"]


# ---------------------------------------------------------------- 재무 (SEC EDGAR)
def _days(a: str, b: str) -> int:
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def _merge(facts: dict, tags: list[str], unit: str, keep) -> list[tuple[str, str, float]]:
    """여러 태그의 값을 기간 종료일 기준으로 합친다(앞 태그 우선). 종료일별 최초 공시값만 남긴다."""
    gaap = facts.get("facts", {}).get("us-gaap", {})
    best: dict[str, tuple[int, str, float]] = {}
    for pri, tag in enumerate(tags):
        for r in gaap.get(tag, {}).get("units", {}).get(unit, []):
            if not keep(r):
                continue
            cur = best.get(r["end"])
            cand = (pri, r["filed"], float(r["val"]))
            if cur is None or (pri, r["filed"]) < (cur[0], cur[1]):
                best[r["end"]] = cand
    return sorted((f, e, v) for e, (_, f, v) in best.items())


def annual_values(facts: dict, tags: list[str], unit: str = "USD") -> list[tuple[str, str, float]]:
    """10-K 연간(기간 330~400일) 값 → [(filed, end, value)]"""
    return _merge(facts, tags, unit, lambda r: str(r.get("form", "")).startswith("10-K") and "start" in r
                  and 330 <= _days(r["start"], r["end"]) <= 400)


def instant_values(facts: dict, tags: list[str], unit: str = "USD") -> list[tuple[str, str, float]]:
    """10-K/10-Q 시점값(자본총계 등) → [(filed, end, value)]"""
    return _merge(facts, tags, unit, lambda r: "start" not in r and str(r.get("form", "")).startswith(("10-K", "10-Q")))


def shares_values(facts: dict) -> list[tuple[str, str, float]]:
    """발행주식수. 표지(dei)에 보통주 클래스가 여러 개면 같은 공시(accn) 안에서 합산한다."""
    rows = facts.get("facts", {}).get("dei", {}).get("EntityCommonStockSharesOutstanding", {}).get("units", {}).get("shares", [])
    by_accn: dict[str, list] = {}
    for r in rows:
        if not str(r.get("form", "")).startswith(("10-K", "10-Q")):
            continue
        a = by_accn.setdefault(r["accn"], [r["filed"], r["end"], 0.0])
        a[2] += float(r["val"])
        a[1] = max(a[1], r["end"])
    out = sorted((f, e, v) for f, e, v in by_accn.values() if v > 0)
    if out:
        return out
    out = instant_values(facts, ["CommonStockSharesOutstanding"], "shares")
    if out:
        return out
    # 마지막 대안: 희석 가중평균 주식수(10-K/10-Q 기간값)
    return _merge(facts, ["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"], "shares",
                  lambda r: str(r.get("form", "")).startswith(("10-K", "10-Q")))


def asof(series: list[tuple[str, str, float]], day: str) -> float:
    """day 까지 공시된 값 중 기간 종료일이 가장 최근인 값."""
    bestv, beste = math.nan, ""
    for filed, end, v in series:
        if filed > day:
            break
        if end >= beste:
            beste, bestv = end, v
    return bestv


def asof_full(series: list[tuple[str, str, float]], day: str) -> tuple[str, float]:
    """asof와 같지만 (기간 종료일, 값)을 돌려준다."""
    bestv, beste = math.nan, ""
    for filed, end, v in series:
        if filed > day:
            break
        if end >= beste:
            beste, bestv = end, v
    return beste, bestv


def split_events(daily: pd.DataFrame) -> list[tuple[str, float]]:
    """일간 데이터의 주식 분할 → [(날짜, 비율)]"""
    s = daily.get("Stock Splits")
    if s is None:
        return []
    s = s[s.fillna(0) > 0]
    return [(d.strftime("%Y-%m-%d"), float(v)) for d, v in s.items()]


def month_end(ym: str) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    nxt = dt.date(y + (m == 12), m % 12 + 1, 1)
    return (nxt - dt.timedelta(days=1)).isoformat()


def fundamentals(facts: dict, months: list[str], raw: pd.Series, splits=None) -> dict[str, list]:
    """SEC companyfacts → 월별 재무 지표"""
    ni = annual_values(facts, ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss",
                               "NetIncomeLossAttributableToParent", "IncomeLossFromContinuingOperations"])
    eq = instant_values(facts, ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"])
    li = instant_values(facts, ["Liabilities"])
    if not li:  # 부채총계를 따로 공시하지 않는 회사: 부채와자본총계 - 자본
        tot = dict((e, (f, v)) for f, e, v in instant_values(facts, ["LiabilitiesAndStockholdersEquity"]))
        eqd = dict((e, v) for f, e, v in eq)
        li = sorted((f, e, v - eqd[e]) for e, (f, v) in tot.items() if e in eqd)
    return metrics(ni, eq, li, shares_values(facts), months, raw, splits=splits)


def metrics(ni, eq, li, sh, months: list[str], raw: pd.Series, cap_unit: float = 1e9,
            splits: list[tuple[str, float]] | None = None) -> dict[str, list]:
    """공시 시계열[(공시일, 기간말, 값)] → 월별 지표.
    per: 시가총액/연간 순이익, pbr: 시가총액/자본, roe: 순이익/자본(%),
    bps·eps: 주당 순자산·주당 순이익, debt: 부채/자본(%), cap: 시가총액(cap_unit 단위)
    """
    out: dict[str, list] = {k: [] for k in ("per", "pbr", "roe", "bps", "eps", "debt", "cap")}
    ok = lambda v: v == v  # NaN 아님
    for ym in months:
        d = month_end(ym)
        px = raw.get(ym, math.nan)
        s_end, s = asof_full(sh, d)
        n, e, l = asof(ni, d), asof(eq, d), asof(li, d)
        # 주식수 기준일 이후 ~ 이번 달 말 사이에 분할이 있었으면 주식수를 그만큼 늘린다(원주가와 단위 맞춤)
        for sd, ratio in splits or []:
            if s_end < sd <= d:
                s *= ratio
        mc = px * s if ok(px) and ok(s) else math.nan
        out["cap"].append(mc / cap_unit if ok(mc) else None)
        per = mc / n if ok(mc) and ok(n) and n > 0 else None
        pbr = mc / e if ok(mc) and ok(e) and e > 0 else None
        # 주식수 단위 오류 등으로 생긴 비정상 값은 버린다
        out["per"].append(per if per is None or 0.5 <= per <= 2000 else None)
        out["pbr"].append(pbr if pbr is None or 0.02 <= pbr <= 500 else None)
        out["roe"].append(n / e * 100 if ok(n) and ok(e) and e > 0 else None)
        out["bps"].append(e / s if ok(e) and ok(s) and s > 0 else None)
        out["eps"].append(n / s if ok(n) and ok(s) and s > 0 else None)
        out["debt"].append(l / e * 100 if ok(l) and ok(e) and e > 0 else None)
    return out


SEC_DIAG: dict = {"requests": 0, "ok": 0, "status": {}, "errors": []}


def sec_get(url: str):
    import requests

    for attempt in range(5):
        try:
            r = requests.get(url, headers={"User-Agent": SEC_UA, "Accept-Encoding": "gzip"}, timeout=60)
            SEC_DIAG["requests"] += 1
            SEC_DIAG["status"][str(r.status_code)] = SEC_DIAG["status"].get(str(r.status_code), 0) + 1
            if r.status_code == 200:
                SEC_DIAG["ok"] += 1
                return r.json()
            if r.status_code == 404:
                return None
            if r.status_code == 429:  # 속도 제한: 충분히 쉬고 다시
                time.sleep(15 * (attempt + 1))
                continue
            print(f"  sec HTTP {r.status_code}: {url}", file=sys.stderr)
            if "body" not in SEC_DIAG:
                import re as _re
                SEC_DIAG["body"] = _re.sub(r"\s+", " ", _re.sub(r"<[^>]+>", " ", r.text))[:300]
        except Exception as e:
            print(f"  sec retry {attempt + 1}: {e}", file=sys.stderr)
            if len(SEC_DIAG["errors"]) < 5:
                SEC_DIAG["errors"].append(f"{type(e).__name__}: {e}"[:200])
        time.sleep(1 + attempt * 2)
    return None


# ---------------------------------------------------------------- 조립
def rnd(v, nd):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return None
    return round(float(v), nd)


def sp500_universe() -> list[tuple[str, str, str]]:
    """위키백과 S&P 500 구성 종목 → [(티커, 이름, 섹터)]. 실패하면 저장된 파일을 쓴다."""
    import io
    import requests

    try:
        html = requests.get("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
                            headers={"User-Agent": SEC_UA}, timeout=30).text
        tb = pd.read_html(io.StringIO(html), attrs={"id": "constituents"})[0]
        rows = [(str(r["Symbol"]).replace(".", "-").strip(), str(r["Security"]).strip(), str(r["GICS Sector"]).strip())
                for _, r in tb.iterrows()]
        if len(rows) > 400:
            UNIVERSE.write_text("ticker,name,sector\n" + "\n".join(",".join(x.replace(",", " ") for x in r) for r in rows) + "\n")
            return rows
    except Exception as e:
        print(f"  위키백과 구성 종목 수집 실패, 저장된 목록 사용: {e}", file=sys.stderr)
    lines = UNIVERSE.read_text().splitlines()[1:]
    return [tuple(l.split(",")[:3]) for l in lines if l.strip()]


def write_split(months: list[str], etf_px: dict[str, pd.Series], stocks: dict[str, dict], meta: dict,
                out_dir: Path = OUT_DIR, anames: dict | None = None) -> None:
    """meta.json(날짜·자산·종목 목록) + px.json + 재무 필드별 파일로 나눠 쓴다."""
    out_dir.mkdir(parents=True, exist_ok=True)
    dump = lambda name, obj: (out_dir / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
    dump("meta.json", {
        "updated": dt.date.today().isoformat(), "meta": meta, "dates": months, "anames": anames or {},
        "assets": {k: [rnd(s.get(m), 4) for m in months] for k, s in etf_px.items()},
        "stocks": {t: {"n": x["n"], "s": x["s"]} for t, x in stocks.items()},
        "fields": list(FIELDS),
    })
    dump("px.json", {t: x["px"] for t, x in stocks.items()})
    for f in FIELDS:
        dump(f"{f}.json", {t: x[f] for t, x in stocks.items() if any(v is not None for v in x[f])})
    for p in sorted(out_dir.iterdir()):
        print(f"  {p.name}: {p.stat().st_size / 1e6:.2f} MB")


def main() -> int:
    today = dt.date.today()
    uni = sp500_universe()
    tickers = [u[0] for u in uni]
    info = {u[0]: u for u in uni}
    print(f"ETF {len(ETFS)}, stocks {len(tickers)}")

    daily = download_prices(ETFS + tickers)
    cur = f"{today.year:04d}-{today.month:02d}"

    etf_m = {}
    for k in ETFS:
        if k not in daily:
            print(f"필수 ETF 데이터 없음: {k}", file=sys.stderr)
            return 1
        etf_m[k] = monthly_px(daily[k])[0]
    last = min(s.index.max() for s in etf_m.values())
    months = [m for m in etf_m["SPY"].index if FIRST_MONTH <= m <= last and m < cur]

    tick_map = sec_get("https://www.sec.gov/files/company_tickers.json") or {}
    if not tick_map:
        print("경고: SEC 티커 목록을 받지 못해 재무 데이터 없이 진행합니다", file=sys.stderr)
    cik = {row["ticker"].upper(): int(row["cik_str"]) for row in tick_map.values()}

    stocks, missing = {}, {}
    for t in tickers:
        if t not in daily:
            continue
        adj, raw = monthly_px(daily[t])
        px = [rnd(adj.get(m), 4) for m in months]
        if sum(v is not None for v in px) < 13:
            continue
        fund = {k: [None] * len(months) for k in FIELDS}
        c = cik.get(t.upper()) or cik.get(t.replace("-", ".").upper()) or cik.get(t.replace("-", "").upper())
        if t in MULTI_CLASS:  # 가격이 크게 다른 주식 클래스가 섞여 시가총액을 정확히 못 구함
            c = None
        if c:
            facts = sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c:010d}.json")
            time.sleep(0.25)
            if facts:
                try:
                    fund = {**fund, **fundamentals(facts, months, raw, splits=split_events(daily[t]))}
                except Exception as e:
                    print(f"  fundamentals failed {t}: {e}", file=sys.stderr)
                    if len(SEC_DIAG["errors"]) < 5:
                        SEC_DIAG["errors"].append(f"{t} {type(e).__name__}: {e}"[:200])
                if not any(v is not None for v in fund["per"]):
                    g = facts.get("facts", {}).get("us-gaap", {})
                    missing[t] = sorted(k for k in g if "NetIncome" in k or "ProfitLoss" in k)[:8]
        else:
            missing[t] = ["no CIK" if t not in MULTI_CLASS else "multi-class"]
        fund["dy"] = monthly_dy(daily[t], months)
        stocks[t] = {"n": info[t][1], "s": info[t][2], "px": px, **{f: [rnd(v, nd) for v in fund[f]] for f, nd in FIELDS.items()}}
        print(f"  {t}: {sum(v is not None for v in px)} months, PER {sum(v is not None for v in stocks[t]['per'])}")

    nf = sum(any(v is not None for v in x["per"]) for x in stocks.values())
    print(f"재무 데이터가 있는 종목: {nf}/{len(stocks)}")
    meta = {"price_source": "Yahoo Finance", "fundamental_source": "SEC EDGAR",
            "universe": "S&P 500 (current constituents)",
            "sec_diag": {**SEC_DIAG, "tickers_in_map": len(cik), "with_fundamentals": nf,
                         "ua_from_secret": bool(os.environ.get("SEC_USER_AGENT")), "no_per": dict(list(missing.items())[:40])}}
    write_split(months, etf_m, stocks, meta)
    print(f"{months[0]}..{months[-1]}, {len(stocks)} stocks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
