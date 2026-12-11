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
    assert d["001"] == {"ni": 2000.0, "eq": 10000.0, "li": 5000.0}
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


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
