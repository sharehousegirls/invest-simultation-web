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
import re
import sys
import time
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "us"
UNIVERSE = ROOT / "data" / "universe_us.csv"  # ticker,name,sector (자동 갱신, 실패 시 이 파일 사용)
MULTI_CLASS = {"BRK-B", "BF-B"}
FIELDS = {"per": 2, "pbr": 3, "roe": 1, "bps": 2, "eps": 2, "debt": 1, "cap": 2, "dy": 2,
          "psr": 2, "ey": 2, "roc": 1, "gpa": 1, "fs": 0, "z": 2, "bby": 2,
          "ncav": 2, "acc": 1, "roe5": 0, "pos5": 0, "cr": 2, "pcr": 2, "dgy": 0}  # 필드: 소수 자리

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


def monthly_dgy(daily: pd.DataFrame, months: list[str]) -> list:
    """배당 연속 증가 연수: 그 달 기준 직전 완결 연도부터 거꾸로, 연간 배당 합계가 전년보다 늘어난 해가 몇 년 이어졌나"""
    if "Dividends" not in daily:
        return [None] * len(months)
    div = daily["Dividends"].fillna(0)
    if not (div > 0).any():
        return [0] * len(months)  # 배당을 준 적 없음
    first = daily.index.min().year
    yearly = div.groupby(div.index.year).sum()
    out = []
    for ym in months:
        y = int(ym[:4]) - 1
        if y - 1 < first:  # 비교할 앞 연도 데이터 없음
            out.append(None)
            continue
        n = 0
        while y - 1 >= first and yearly.get(y, 0) > yearly.get(y - 1, 0) > 0:
            n += 1
            y -= 1
        out.append(n)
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


US_EXT_TAGS = {  # 추가 재무 항목: (종류, 태그 후보)
    "sales": ("annual", ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet",
                         "RevenueFromContractWithCustomerIncludingAssessedTax"]),
    "op": ("annual", ["OperatingIncomeLoss"]),
    "gp": ("annual", ["GrossProfit"]),
    "cfo": ("annual", ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]),
    "bb": ("annual", ["PaymentsForRepurchaseOfCommonStock"]),
    "assets": ("instant", ["Assets"]),
    "ca": ("instant", ["AssetsCurrent"]),
    "cl": ("instant", ["LiabilitiesCurrent"]),
    "re": ("instant", ["RetainedEarningsAccumulatedDeficit"]),
}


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
    ext = {k: (annual_values if kind == "annual" else instant_values)(facts, tags) for k, (kind, tags) in US_EXT_TAGS.items()}
    return metrics(ni, eq, li, shares_values(facts), months, raw, splits=splits, ext=ext)


def at_end(series, end: str, day: str, tol: int = 20) -> float:
    """기간 종료일이 end(±tol일)인 값 중 day까지 공시된 것"""
    for filed, e, v in series:
        if filed <= day and abs(_days(e, end)) <= tol:
            return v
    return math.nan


def year_before(end: str) -> str:
    d = dt.date.fromisoformat(end)
    try:
        return d.replace(year=d.year - 1).isoformat()
    except ValueError:  # 2월 29일
        return (d - dt.timedelta(days=365)).isoformat()


EXT_FIELDS = ("psr", "ey", "roc", "gpa", "fs", "z", "bby", "ncav", "acc", "roe5", "pos5", "cr", "pcr")


def metrics(ni, eq, li, sh, months: list[str], raw: pd.Series, cap_unit: float = 1e9,
            splits: list[tuple[str, float]] | None = None, ext: dict | None = None) -> dict[str, list]:
    """공시 시계열[(공시일, 기간말, 값)] → 월별 지표.
    기본: per·pbr·roe(%)·bps·eps·debt(%)·cap(cap_unit 단위)
    확장(ext가 있을 때, 유명 투자자 지표):
      psr  시가총액/매출 (켄 피셔)
      ey   이익수익률 = 영업이익/기업가치(%) (그린블랫 마법공식), 기업가치 ≈ 시가총액 + 부채총계 - 유동자산
      roc  자본수익률 = 영업이익/(자산총계-유동부채)(%) (그린블랫)
      gpa  매출총이익/자산총계(%) (노비마크스)
      fs   F-스코어 0~9 (피오트로스키), 확인 가능한 항목 비율로 환산, 6개 이상일 때만
      z    Z-스코어 (알트만)
      bby  자사주 매입 수익률 = 연간 자사주 매입액/시가총액(%) — 배당수익률과 더하면 주주수익률(메브 페이버)
      ncav 시가총액 / 순유동자산(유동자산-부채총계) (그레이엄 넷넷: 0.67 이하)
      acc  발생액 = (순이익-영업현금흐름)/자산(%) (리처드 슬론: 낮을수록 이익의 질이 좋음)
      roe5 최근 5개 사업연도 중 ROE 15% 이상인 해 수 (버핏식 꾸준한 수익성)
      pos5 최근 5개 사업연도 중 흑자인 해 수 (그레이엄 이익 안정성)
      cr   유동비율 = 유동자산/유동부채 (그레이엄 2 이상)
      pcr  시가총액/영업현금흐름 (PCR, 강환국 슈퍼밸류 구성 요소)
    """
    ext = ext or {}
    E = {k: ext.get(k, []) for k in ("sales", "op", "gp", "cfo", "bb", "assets", "ca", "cl", "re")}
    keys = ("per", "pbr", "roe", "bps", "eps", "debt", "cap") + EXT_FIELDS
    out: dict[str, list] = {k: [] for k in keys}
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
        bad = (per is not None and not 0.5 <= per <= 2000) or (pbr is not None and not 0.02 <= pbr <= 500)
        out["per"].append(None if bad else per)
        out["pbr"].append(None if bad else pbr)
        out["roe"].append(n / e * 100 if ok(n) and ok(e) and e > 0 else None)
        out["bps"].append(e / s if ok(e) and ok(s) and s > 0 else None)
        out["eps"].append(n / s if ok(n) and ok(s) and s > 0 else None)
        out["debt"].append(l / e * 100 if ok(l) and ok(e) and e > 0 else None)

        # ---- 확장 지표: 최근 연간 결산(순이익 기준일) 시점의 값으로 계산
        ne, _ = asof_full(ni, d)
        if not ne or bad or not ok(mc):
            for k in EXT_FIELDS:
                out[k].append(None)
            continue
        cur = {k: at_end(v, ne, d) for k, v in E.items()}
        prv = {k: at_end(v, year_before(ne), d) for k, v in E.items()}
        n0, n1 = at_end(ni, ne, d), at_end(ni, year_before(ne), d)
        l0, l1 = at_end(li, ne, d), at_end(li, year_before(ne), d)
        A, A1 = cur["assets"], prv["assets"]
        sales, op = cur["sales"], cur["op"]
        out["psr"].append(mc / sales if ok(sales) and sales > 0 else None)
        ev = mc + (l0 if ok(l0) else 0) - (cur["ca"] if ok(cur["ca"]) else 0)
        out["ey"].append(op / ev * 100 if ok(op) and ok(l0) and ev > 0 else None)
        cap_emp = A - cur["cl"] if ok(A) and ok(cur["cl"]) else math.nan
        out["roc"].append(op / cap_emp * 100 if ok(op) and ok(cap_emp) and cap_emp > 0 else None)
        out["gpa"].append(cur["gp"] / A * 100 if ok(cur["gp"]) and ok(A) and A > 0 else None)
        # F-스코어: 확인 가능한 검사만 채점
        tests = []
        roa0 = n0 / A if ok(n0) and ok(A) and A > 0 else math.nan
        roa1 = n1 / A1 if ok(n1) and ok(A1) and A1 > 0 else math.nan
        if ok(roa0): tests.append(roa0 > 0)
        if ok(cur["cfo"]): tests.append(cur["cfo"] > 0)
        if ok(roa0) and ok(roa1): tests.append(roa0 > roa1)
        if ok(cur["cfo"]) and ok(n0): tests.append(cur["cfo"] > n0)
        if ok(l0) and ok(l1) and ok(A) and ok(A1) and A > 0 and A1 > 0: tests.append(l0 / A < l1 / A1)
        if all(ok(x) for x in (cur["ca"], cur["cl"], prv["ca"], prv["cl"])) and cur["cl"] > 0 and prv["cl"] > 0:
            tests.append(cur["ca"] / cur["cl"] > prv["ca"] / prv["cl"])
        s0, s1 = asof(sh, d), asof(sh, year_before(d))
        if ok(s0) and ok(s1) and s1 > 0: tests.append(s0 <= s1 * 1.02)
        if all(ok(x) for x in (cur["gp"], sales, prv["gp"], prv["sales"])) and sales > 0 and prv["sales"] > 0:
            tests.append(cur["gp"] / sales > prv["gp"] / prv["sales"])
        if all(ok(x) for x in (sales, prv["sales"], A, A1)) and A > 0 and A1 > 0:
            tests.append(sales / A > prv["sales"] / A1)
        out["fs"].append(round(sum(tests) / len(tests) * 9) if len(tests) >= 6 else None)
        # Z-스코어
        if all(ok(x) for x in (A, cur["ca"], cur["cl"], cur["re"], op, sales, l0)) and A > 0 and l0 > 0:
            out["z"].append(1.2 * (cur["ca"] - cur["cl"]) / A + 1.4 * cur["re"] / A + 3.3 * op / A + 0.6 * mc / l0 + 1.0 * sales / A)
        else:
            out["z"].append(None)
        out["bby"].append(cur["bb"] / mc * 100 if ok(cur["bb"]) and cur["bb"] >= 0 else None)
        ncav = cur["ca"] - l0 if ok(cur["ca"]) and ok(l0) else math.nan
        out["ncav"].append(mc / ncav if ok(ncav) and ncav > 0 else None)
        out["acc"].append((n0 - cur["cfo"]) / A * 100 if all(ok(x) for x in (n0, cur["cfo"], A)) and A > 0 else None)
        out["cr"].append(cur["ca"] / cur["cl"] if ok(cur["ca"]) and ok(cur["cl"]) and cur["cl"] > 0 else None)
        out["pcr"].append(mc / cur["cfo"] if ok(cur["cfo"]) and cur["cfo"] > 0 else None)
        roes, poss, end = [], [], ne
        for _ in range(5):
            nj, ej = at_end(ni, end, d), at_end(eq, end, d)
            if ok(nj):
                poss.append(nj > 0)
                if ok(ej) and ej > 0:
                    roes.append(nj / ej >= 0.15)
            end = year_before(end)
        out["roe5"].append(sum(roes) if len(roes) >= 3 else None)
        out["pos5"].append(sum(poss) if len(poss) >= 3 else None)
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
        "stocks": {t: {"n": x["n"], "s": x["s"], **({"u": x["u"]} if "u" in x else {})} for t, x in stocks.items()},
        "fields": list(FIELDS),
    })
    dump("px.json", {t: x["px"] for t, x in stocks.items()})
    for f in FIELDS:
        dump(f"{f}.json", {t: x[f] for t, x in stocks.items() if any(v is not None for v in x[f])})
    for p in sorted(out_dir.iterdir()):
        print(f"  {p.name}: {p.stat().st_size / 1e6:.2f} MB")


MIN_CAP_BN = 0.3  # S&P 500 밖 종목은 시가총액 3억 달러 이상만(초소형·유령주 제외)


def us_listed() -> dict[str, tuple[int, str]]:
    """SEC 거래소 상장 목록 → {티커: (CIK, 이름)}. NYSE·나스닥 보통주 추정(워런트·우선주·스팩 제외)."""
    j = sec_get("https://www.sec.gov/files/company_tickers_exchange.json") or {}
    f = {n: i for i, n in enumerate(j.get("fields", []))}
    out, seen = {}, set()
    for row in j.get("data", []):
        cik, name, t, ex = row[f["cik"]], str(row[f["name"]]), str(row[f["ticker"]] or ""), str(row[f["exchange"]] or "")
        if ex not in ("NYSE", "Nasdaq") or not re.fullmatch(r"[A-Z]{1,5}", t) or cik in seen:
            continue
        if re.search(r"acquisition|blank check|\bspac\b", name, re.I):
            continue
        seen.add(cik)
        out[t] = (int(cik), name)
    return out


def bulk_facts():
    """SEC companyfacts.zip(전 기업 재무 묶음)을 받아 ZipFile로 연다. 실패하면 None."""
    import tempfile
    import zipfile
    import requests

    path = Path(tempfile.gettempdir()) / "companyfacts.zip"
    try:
        with requests.get("https://www.sec.gov/Archives/edgar/daily-index/xbrl/companyfacts.zip",
                          headers={"User-Agent": SEC_UA}, stream=True, timeout=600) as r:
            SEC_DIAG["bulk_status"] = r.status_code
            r.raise_for_status()
            with open(path, "wb") as fh:
                for chunk in r.iter_content(1 << 20):
                    fh.write(chunk)
        print(f"  companyfacts.zip {path.stat().st_size / 1e9:.2f} GB")
        return zipfile.ZipFile(path)
    except Exception as e:
        SEC_DIAG["errors"].append(f"bulk {type(e).__name__}: {e}"[:200])
        print(f"  SEC 묶음 다운로드 실패, 종목별로 받습니다: {e}", file=sys.stderr)
        return None


def main() -> int:
    today = dt.date.today()
    cur = f"{today.year:04d}-{today.month:02d}"
    sp = {u[0]: u for u in sp500_universe()}
    listed = us_listed()
    tickers = list(dict.fromkeys(list(sp) + list(listed)))
    print(f"ETF {len(ETFS)}, S&P 500 {len(sp)}, 상장 후보 {len(tickers)}")

    daily = download_prices(ETFS)
    etf_m = {}
    for k in ETFS:
        if k not in daily:
            print(f"필수 ETF 데이터 없음: {k}", file=sys.stderr)
            return 1
        etf_m[k] = monthly_px(daily[k])[0]
    last = min(s.index.max() for s in etf_m.values())
    months = [m for m in etf_m["SPY"].index if FIRST_MONTH <= m <= last and m < cur]

    # 시세: 50개씩 받아 바로 월간 값으로 줄인다(메모리 절약)
    px_m: dict[str, tuple] = {}
    for i in range(0, len(tickers), 50):
        chunk = download_prices(tickers[i:i + 50])
        for t, d in chunk.items():
            adj, raw = monthly_px(d)
            px = [rnd(adj.get(m), 4) for m in months]
            if sum(v is not None for v in px) >= 13:
                px_m[t] = (px, raw, split_events(d), monthly_dy(d, months), monthly_dgy(d, months))
        print(f"  시세 {min(i + 50, len(tickers))}/{len(tickers)} (유효 {len(px_m)})")

    cik = {t: v[0] for t, v in listed.items()}
    if any(t not in cik for t in sp):  # S&P 500 중 거래소 목록에 없는 종목(BRK-B 등)
        tick_map = sec_get("https://www.sec.gov/files/company_tickers.json") or {}
        for row in tick_map.values():
            cik.setdefault(row["ticker"].upper().replace(".", "-"), int(row["cik_str"]))
    zf = bulk_facts()

    stocks, missing = {}, {}
    for t, (px, raw, spl, dy, dgy) in px_m.items():
        fund = {k: [None] * len(months) for k in FIELDS}
        c = None if t in MULTI_CLASS else cik.get(t)
        facts = None
        if c:
            if zf is not None:
                try:
                    facts = json.loads(zf.read(f"CIK{c:010d}.json"))
                except KeyError:
                    facts = None
            elif t in sp:  # 묶음 실패 시 S&P 500만 종목별로
                facts = sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c:010d}.json")
                time.sleep(0.25)
        if facts:
            try:
                fund = {**fund, **fundamentals(facts, months, raw, splits=spl)}
            except Exception as e:
                if len(SEC_DIAG["errors"]) < 8:
                    SEC_DIAG["errors"].append(f"{t} {type(e).__name__}: {e}"[:200])
        fund["dy"], fund["dgy"] = dy, dgy
        lastcap = next((v for v in reversed(fund["cap"]) if v is not None), None)
        in_sp = t in sp
        if not in_sp and (lastcap is None or lastcap < MIN_CAP_BN):
            continue
        if in_sp and not any(v is not None for v in fund["per"]):
            missing[t] = ["no CIK"] if not c else ["no facts" if not facts else "no PER"]
        name = sp[t][1] if in_sp else listed.get(t, (0, t))[1]
        stocks[t] = {"n": name, "s": sp[t][2] if in_sp else "", "u": 1 if in_sp else 0, "px": px,
                     **{f: [rnd(v, nd) for v in fund[f]] for f, nd in FIELDS.items()}}

    nf = sum(any(v is not None for v in x["per"]) for x in stocks.values())
    print(f"최종 {len(stocks)}종목 (S&P 500 {sum(x['u'] for x in stocks.values())}), 재무 있음 {nf}")
    meta = {"price_source": "Yahoo Finance", "fundamental_source": "SEC EDGAR",
            "universe": f"NYSE·나스닥 보통주 중 S&P 500 + 시가총액 {MIN_CAP_BN * 1000:.0f}백만 달러 이상 (현재 기준)",
            "sec_diag": {**SEC_DIAG, "with_fundamentals": nf, "bulk": zf is not None,
                         "ua_from_secret": bool(os.environ.get("SEC_USER_AGENT")), "no_per_sp500": dict(list(missing.items())[:40])}}
    write_split(months, etf_m, stocks, meta, out_dir=OUT_DIR)
    print(f"{months[0]}..{months[-1]}, {len(stocks)} stocks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
