# 퀀트 백테스트 랩

자산배분 · 팩터 · 기술적 지표 · 직접 조립 퀀트 전략을 과거 데이터로 시뮬레이션하고, 누적 수익률 그래프와 CAGR · MDD · 샤프지수를 벤치마크와 비교하는 무료 웹 서비스입니다.

## 구성

| 경로 | 역할 |
|---|---|
| `index.html`, `css/app.css` | 화면 |
| `js/data.js` | `data/market.json` 로드. 없으면 가상 샘플 데이터로 동작 |
| `js/engine.js` | 지표(이동평균·모멘텀·RSI·변동성)와 백테스트 엔진 |
| `js/strategies.js` | 전략 목록 — 새 전략은 여기에 객체 하나 추가 |
| `js/app.js` | 화면 조작, 차트, 지표 표, 월별 히트맵 |
| `scripts/fetch_data.py` | 시세(Yahoo Finance) + 재무(SEC EDGAR) 수집 → `data/market.json` |
| `data/universe.txt` | 팩터 전략 대상 종목(현재 S&P 100) |
| `.github/workflows/update-data.yml` | 매월 3일 데이터 자동 갱신 |
| `.github/workflows/deploy.yml` | GitHub Pages 배포 |

## 전략

- **자산배분**: 60/40, 올웨더, 영구 포트폴리오, 듀얼 모멘텀(GEM), VAA
- **팩터**: 조건 검색(PER·PBR·ROE·BPS·EPS·부채비율·시가총액 필터 + 정렬), 고ROE, 저PER, 저PBR, 모멘텀(12-1), 저변동성, 소형주, 밸류+모멘텀
- **기술지표**: 이동평균 추세, 골든/데드 크로스, RSI 역추세, 볼린저 밴드 돌파
- **직접 조립**: 이동평균·모멘텀·RSI·변동성 조건을 AND/OR로 결합

## 데이터 원칙

- 월말 기준. 신호는 그 달 말까지의 정보로만 만들고 다음 달 수익률에 적용합니다.
- 수익률은 배당·분할 반영 수정주가, 시가총액은 분할 전 실제 주가 × 당시 공시 주식수로 계산합니다.
- PER·PBR은 SEC 공시일 이후에만 반영합니다(미래 정보 사용 없음).
- 한계: 종목 유니버스가 현재 S&P 100이라 생존 편향이 있습니다.

## SEC 재무 데이터 설정

SEC는 자동 요청에 이름과 연락 가능한 이메일이 담긴 User-Agent를 요구합니다(없으면 403).
레포 Settings → Secrets and variables → Actions → New repository secret 에서
이름 `SEC_USER_AGENT`, 값 `Quant Backtest Lab 본인이메일@example.com` 형식으로 등록하세요.

## 로컬 실행

```bash
python3 -m http.server 8000      # http://localhost:8000
npm test                         # 엔진·변환 테스트
pip install -r scripts/requirements.txt && python3 scripts/fetch_data.py   # 실제 데이터 수집
```

투자 권유가 아닌 교육·연구용 시뮬레이션입니다.
