"""네트워크 없이 데이터 변환 로직을 검사한다. 실행: python tests/test_fetch.py"""
import math
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch_data as fd  # noqa: E402


def test_split_and_monthly():
    idx = pd.to_datetime(["2020-01-30", "2020-01-31", "2020-02-28", "2020-03-31"])
    # 2020-02-28에 4:1 분할. 분할 반영 종가는 과거도 1/4로 표시된다.
    df = pd.DataFrame({"Adj Close": [24.0, 25.0, 26.0, 27.0], "Close": [25.0, 25.0, 26.0, 27.0],
                       "Stock Splits": [0, 0, 4.0, 0]}, index=idx)
    adj, raw = fd.monthly_px(df)
    assert list(adj.index) == ["2020-01", "2020-02", "2020-03"]
    assert adj["2020-01"] == 25.0
    assert raw["2020-01"] == 100.0, raw  # 분할 전 실제 주가
    assert raw["2020-02"] == 26.0 and raw["2020-03"] == 27.0


def facts():
    return {"facts": {
        "us-gaap": {
            "NetIncomeLoss": {"units": {"USD": [
                {"start": "2019-01-01", "end": "2019-12-31", "val": 10e9, "form": "10-K", "filed": "2020-02-15", "accn": "a1"},
                {"start": "2019-01-01", "end": "2019-12-31", "val": 11e9, "form": "10-K", "filed": "2021-02-15", "accn": "a2"},  # 재공시: 무시
                {"start": "2020-01-01", "end": "2020-12-31", "val": 20e9, "form": "10-K", "filed": "2021-02-15", "accn": "a2"},
                {"start": "2020-10-01", "end": "2020-12-31", "val": 5e9, "form": "10-K", "filed": "2021-02-15", "accn": "a2"},  # 분기: 무시
            ]}},
            "Liabilities": {"units": {"USD": [
                {"end": "2019-12-31", "val": 25e9, "form": "10-K", "filed": "2020-02-15", "accn": "a1"},
            ]}},
            "StockholdersEquity": {"units": {"USD": [
                {"end": "2019-12-31", "val": 50e9, "form": "10-K", "filed": "2020-02-15", "accn": "a1"},
                {"end": "2020-06-30", "val": 60e9, "form": "10-Q", "filed": "2020-08-01", "accn": "q2"},
            ]}},
        },
        "dei": {"EntityCommonStockSharesOutstanding": {"units": {"shares": [
            {"end": "2020-01-20", "val": 0.8e9, "form": "10-K", "filed": "2020-02-15", "accn": "a1"},
            {"end": "2020-01-20", "val": 0.2e9, "form": "10-K", "filed": "2020-02-15", "accn": "a1"},  # 다른 클래스: 합산
        ]}}},
    }}


def test_fundamentals_point_in_time():
    months = ["2020-01", "2020-03", "2020-09", "2021-03"]
    raw = pd.Series({"2020-01": 100.0, "2020-03": 100.0, "2020-09": 100.0, "2021-03": 200.0})
    f = fd.fundamentals(facts(), months, raw)
    per, pbr, cap = f["per"], f["pbr"], f["cap"]
    assert per[0] is None and cap[0] is None  # 1월말엔 아직 공시 전
    assert cap[1] == 100.0  # 100달러 × 10억주 = 1000억달러 = 100(십억)
    assert math.isclose(per[1], 10.0)  # 1000억 / 순이익 100억
    assert math.isclose(pbr[1], 2.0)
    assert math.isclose(pbr[2], 100e9 / 60e9)  # 10-Q 자본 반영
    assert math.isclose(per[3], 200e9 / 20e9)  # 2020년 순이익 반영, 재공시값 무시
    assert math.isclose(f["roe"][1], 20.0)  # 100억 / 500억
    assert math.isclose(f["bps"][1], 50.0) and math.isclose(f["eps"][1], 10.0)
    assert math.isclose(f["debt"][1], 50.0)  # 250억 / 500억


def test_rounding():
    assert fd.rnd(1.234567, 4) == 1.2346 and fd.rnd(float("nan"), 2) is None and fd.rnd(None, 2) is None


def test_merge_tags_and_liabilities_fallback():
    f = {"facts": {"us-gaap": {
        "ProfitLoss": {"units": {"USD": [{"start": "2019-01-01", "end": "2019-12-31", "val": 7e9, "form": "10-K", "filed": "2020-02-01"}]}},
        "NetIncomeLoss": {"units": {"USD": [{"start": "2020-01-01", "end": "2020-12-31", "val": 9e9, "form": "10-K", "filed": "2021-02-01"}]}},
        "StockholdersEquity": {"units": {"USD": [{"end": "2020-12-31", "val": 40e9, "form": "10-K", "filed": "2021-02-01"}]}},
        "LiabilitiesAndStockholdersEquity": {"units": {"USD": [{"end": "2020-12-31", "val": 100e9, "form": "10-K", "filed": "2021-02-01"}]}},
        "WeightedAverageNumberOfDilutedSharesOutstanding": {"units": {"shares": [{"start": "2020-01-01", "end": "2020-12-31", "val": 1e9, "form": "10-K", "filed": "2021-02-01"}]}},
    }}}
    ni = fd.annual_values(f, ["NetIncomeLoss", "ProfitLoss"])
    assert [v for _, _, v in ni] == [7e9, 9e9]  # 두 태그 병합
    out = fd.fundamentals(f, ["2021-03"], pd.Series({"2021-03": 50.0}))
    assert math.isclose(out["debt"][0], 150.0)  # (1000억-400억)/400억
    assert math.isclose(out["per"][0], 50e9 / 9e9)  # 주식수 대안(가중평균) 사용


def test_dividend_yield():
    idx = pd.date_range("2020-01-01", "2021-03-31", freq="B")
    df = pd.DataFrame({"Close": 100.0, "Dividends": 0.0}, index=idx)
    for d in ["2020-03-16", "2020-06-15", "2020-09-15", "2020-12-15"]:
        df.loc[d, "Dividends"] = 1.0
    dy = fd.monthly_dy(df, ["2020-02", "2020-12", "2021-03"])
    assert dy == [0.0, 4.0, 3.0], dy  # 2021-03: 2020-03-16 배당이 365일 밖으로


def test_dividend_growth_years():
    idx = pd.date_range("2016-01-01", "2021-12-31", freq="B")
    df = pd.DataFrame({"Close": 100.0, "Dividends": 0.0}, index=idx)
    for y, a in [(2016, 1.0), (2017, 1.1), (2018, 1.2), (2019, 1.2), (2020, 1.3), (2021, 1.4)]:
        df.loc[f"{y}-06-15", "Dividends"] = a
    g = fd.monthly_dgy(df, ["2017-03", "2019-03", "2020-03", "2022-01"])
    assert g == [None, 2, 0, 2], g  # 2018까지 2년 증가, 2019 동결로 끊김, 2020·2021 다시 2년


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
