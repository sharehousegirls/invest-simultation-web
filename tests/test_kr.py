"""한국 데이터 변환 로직 검사(네트워크 없음). 실행: python tests/test_kr.py"""
import math
import re
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch_data as fd  # noqa: E402
import fetch_kr as kr  # noqa: E402


def test_parse_multi_prefers_consolidated():
    rows = [
        {"corp_code": "001", "fs_div": "OFS", "account_nm": "당기순이익", "thstrm_amount": "1,000"},
        {"corp_code": "001", "fs_div": "CFS", "account_nm": "당기순이익(손실)", "thstrm_amount": "2,000"},
        {"corp_code": "001", "fs_div": "CFS", "account_nm": "자본총계", "thstrm_amount": "10,000"},
        {"corp_code": "001", "fs_div": "CFS", "account_nm": "부채총계", "thstrm_amount": "5,000"},
        {"corp_code": "002", "fs_div": "OFS", "account_nm": "당기순이익", "thstrm_amount": "-300"},
        {"corp_code": "002", "fs_div": "OFS", "account_nm": "자본총계", "thstrm_amount": "-"},
    ]
    d = kr.parse_multi(rows)
    assert d["001"] == {"ni": 2000.0, "eq": 10000.0, "li": 5000.0}  # 연결 우선
    assert d["002"] == {"ni": -300.0}


def test_common_shares():
    rows = [{"se": "보통주", "istc_totqy": "5,969,782,550"}, {"se": "우선주", "istc_totqy": "822,886,700"}, {"se": "합계", "istc_totqy": "6,792,669,250"}]
    assert kr.common_shares(rows) == 5969782550
    assert kr.common_shares([{"se": "합계", "istc_totqy": "100"}]) == 100
    assert math.isnan(kr.common_shares([]))


def test_naver_regex():
    html = ('<a href="/item/main.naver?code=005930" class="tltle">삼성전자</a>'
            '<a href="/item/main.naver?code=005935" class="tltle">삼성전자우</a>'
            '<a href="/item/main.naver?code=123450" class="tltle">하나금융스팩1호</a>')
    found = re.findall(r'href="/item/main\.naver\?code=(\d{6})"[^>]*class="tltle"[^>]*>([^<]+)<', html)
    keep = [(c, n) for c, n in found if c.endswith("0") and "스팩" not in n]
    assert keep == [("005930", "삼성전자")]


def test_metrics_with_dart_series():
    # 2020 사업연도 값은 2021-04-01부터 반영
    ni = [(kr.avail(2020), "2020-12-31", 1e12)]
    eq = [(kr.avail(2020), "2020-12-31", 1e13)]
    li = [(kr.avail(2020), "2020-12-31", 5e12)]
    sh = [(kr.avail(2020), "2020-12-31", 1e8)]
    raw = pd.Series({"2021-03": 100000.0, "2021-04": 100000.0})
    f = fd.metrics(ni, eq, li, sh, ["2021-03", "2021-04"], raw)
    assert f["per"][0] is None  # 아직 공시 전
    assert math.isclose(f["per"][1], 10.0) and math.isclose(f["pbr"][1], 1.0)
    assert math.isclose(f["roe"][1], 10.0) and math.isclose(f["debt"][1], 50.0)
    assert math.isclose(f["eps"][1], 10000.0) and math.isclose(f["cap"][1], 10000.0)  # 십억원 단위: 10조원


def test_split_after_report_adjusts_shares():
    # 2017년 말 주식수 1억주, 2018-05-04 50:1 분할 → 2018-06 시가총액은 분할 후 주가 × 50억주
    sh = [("2018-04-01", "2017-12-31", 1e8)]
    ni = [("2018-04-01", "2017-12-31", 1e12)]
    raw = pd.Series({"2018-04": 2_500_000.0, "2018-06": 50_000.0})
    f = fd.metrics(ni, [], [], sh, ["2018-04", "2018-06"], raw, splits=[("2018-05-04", 50.0)])
    assert math.isclose(f["cap"][0], 250000.0) and math.isclose(f["cap"][1], 250000.0)  # 250조원 유지
    assert math.isclose(f["per"][1], 250.0)


def test_parse_multi_extended_accounts():
    rows = [{"corp_code": "003", "fs_div": "CFS", "account_nm": n, "thstrm_amount": v} for n, v in [
        ("자산총계", "100"), ("유동자산", "40"), ("유동부채", "20"), ("이익잉여금", "30"), ("영업수익", "80"), ("영업이익(손실)", "12"), ("당기순이익", "8")]]
    assert kr.parse_multi(rows)["003"] == {"assets": 100.0, "ca": 40.0, "cl": 20.0, "re": 30.0, "sales": 80.0, "op": 12.0, "ni": 8.0}


def test_investor_metrics():
    # 2019·2020 연간값, 2021-04 시점: 시가총액 1000(십억 단위 계산 위해 cap_unit=1)
    y = lambda yr, v: (kr.avail(yr), f"{yr}-12-31", v)
    ni = [y(2019, 50), y(2020, 80)]; eq = [y(2019, 400), y(2020, 500)]; li = [y(2019, 300), y(2020, 250)]
    sh = [y(2019, 10), y(2020, 10)]
    ext = {"assets": [y(2019, 700), y(2020, 750)], "ca": [y(2019, 200), y(2020, 300)], "cl": [y(2019, 150), y(2020, 120)],
           "re": [y(2020, 200)], "sales": [y(2019, 900), y(2020, 1000)], "op": [y(2020, 100)]}
    f = fd.metrics(ni, eq, li, sh, ["2021-04"], pd.Series({"2021-04": 100.0}), cap_unit=1, ext=ext)
    assert math.isclose(f["psr"][0], 1.0)                     # 1000/1000
    assert math.isclose(f["ey"][0], 100 / (1000 + 250 - 300) * 100)
    assert math.isclose(f["roc"][0], 100 / (750 - 120) * 100)
    z = 1.2 * 180 / 750 + 1.4 * 200 / 750 + 3.3 * 100 / 750 + 0.6 * 1000 / 250 + 1.0 * 1000 / 750
    assert math.isclose(f["z"][0], z)
    # F-스코어 검사: ROA>0, ROA 증가, 부채비율 감소, 유동비율 증가, 주식수 유지, 자산회전율 증가 = 6/6 → 9
    assert f["fs"][0] == 9
    assert f["gpa"][0] is None and f["bby"][0] is None  # 매출총이익·자사주 정보 없음
    assert f["ncav"][0] == 20.0          # 1000 / (300 - 250)
    assert math.isclose(f["cr"][0], 2.5)  # 300 / 120
    assert f["pos5"][0] is None           # 연간 순이익이 2년치뿐(3년 미만)
    assert f["acc"][0] is None and f["pcr"][0] is None  # 영업현금흐름 없음


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
