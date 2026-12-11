// 전략 정의. fn(params) → (t → {자산: 비중})
// 새 전략을 추가하려면 해당 분류 배열에 객체 하나를 넣으면 된다.
import { D } from './data.js';
import { sma, mom, rsi, vol, score13612, best, topN, rankOf } from './engine.js';
import { rankAt, SCORE_FIELDS, peg, graham, trend, factorScores, grahamDef, buffett, high52, capTop } from './scores.js';

const pA = { k: 'a', l: '대상 자산', type: 'asset', v: 'SPY' };
const pReb = v => ({ k: 'reb', l: '리밸런싱 주기', type: 'sel', v, opts: [[1, '매월'], [3, '분기'], [6, '반기'], [12, '매년']] });
const pN = { k: 'n', l: '보유 종목 수', v: 10, min: 3, max: 30 };
const hold = (a, ok) => (ok ? { [a]: 1 } : { [D.CASH]: 1 });
const m121 = (k, t) => (t < 12 ? NaN : D.P[k][t - 1] / D.P[k][t - 12] - 1);
const pos = v => (v > 0 ? v : NaN);
// S&P 500 업종(GICS) → 한국어
export const SECTORS = [['Information Technology', '정보기술(반도체·소프트웨어)'], ['Health Care', '헬스케어'], ['Financials', '금융'], ['Consumer Discretionary', '경기소비재(자동차·유통)'],
  ['Communication Services', '커뮤니케이션(인터넷·미디어)'], ['Industrials', '산업재'], ['Consumer Staples', '필수소비재'], ['Energy', '에너지'], ['Utilities', '유틸리티'], ['Real Estate', '부동산'], ['Materials', '소재']]; // 적자 기업(PER 음수)은 제외
const off = x => x === '' || x == null || Number.isNaN(+x); // 빈 조건은 사용 안 함

export const STRATEGIES = {
  alloc: [
    { id: '6040', name: '60/40 포트폴리오', desc: '미국 주식 60%, 중기채 40%를 정해진 주기마다 원래 비중으로 되돌립니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .6, IEF: .4 }) },
    { id: 'aw', name: '올웨더(사계절)', desc: '주식 30%, 장기채 40%, 중기채 15%, 금 7.5%, 원자재 7.5%. 어떤 경제 국면에도 버티는 것을 목표로 합니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .3, TLT: .4, IEF: .15, GLD: .075, DBC: .075 }) },
    { id: 'pp', name: '영구 포트폴리오', desc: '주식·장기채·금·현금을 25%씩 똑같이 나눠 담습니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .25, TLT: .25, GLD: .25, SHY: .25 }) },
    { id: 'gem', name: '듀얼 모멘텀(GEM)', desc: '미국 주식 12개월 수익률이 현금보다 높으면 미국·선진국 주식 중 더 강한 쪽에, 아니면 중기채에 전액 투자합니다.', ps: [],
      fn: () => t => (mom('SPY', t, 12) > mom('SHY', t, 12) ? { [mom('SPY', t, 12) >= mom('EFA', t, 12) ? 'SPY' : 'EFA']: 1 } : { IEF: 1 }) },
    { id: 'gtaa', name: 'GTAA 5(메브 페이버)', desc: '미국 주식·선진국 주식·중기채·원자재·리츠에 20%씩 나누되, 각 자산이 10개월 이동평균 아래로 내려가면 그 몫은 단기채(현금)로 옮깁니다. 파버의 대표 추세 추종 자산배분이에요.', ps: [],
      fn: () => t => { const w = {}; for (const a of ['SPY', 'EFA', 'IEF', 'DBC', 'VNQ']) { const k = D.P[a][t] > sma(a, t, 10) ? a : 'SHY'; w[k] = (w[k] || 0) + .2; } return w; } },
    { id: 'rp', name: '리스크 패리티(달리오식 단순화)', desc: '주식·장기채·중기채·금·원자재의 최근 12개월 변동성을 재서, 덜 흔들리는 자산일수록 많이 담아 각 자산이 같은 크기의 위험을 지도록 합니다. 레이 달리오 올웨더의 바탕이 된 생각이에요.', ps: [pReb(1)],
      fn: () => t => { const as = ['SPY', 'TLT', 'IEF', 'GLD', 'DBC'], iv = as.map(a => 1 / vol(a, t, 12)); if (!iv.every(Number.isFinite)) return { SPY: .3, TLT: .4, IEF: .15, GLD: .075, DBC: .075 }; const s = iv.reduce((a, b) => a + b, 0), w = {}; as.forEach((a, i) => (w[a] = iv[i] / s)); return w; } },
    { id: 'vaa', name: 'VAA(공격형 단순화)', desc: '공격 자산(미국·선진국·신흥국·리츠)의 모멘텀 점수(1·3·6·12개월 가중)가 모두 양수면 가장 강한 하나에, 하나라도 음수면 방어 자산(장기채·중기채·단기채) 중 최강에 투자합니다.', ps: [],
      fn: () => t => { const o = ['SPY', 'EFA', 'EEM', 'VNQ']; return o.every(k => score13612(k, t) > 0) ? { [best(o, score13612, t)]: 1 } : { [best(['TLT', 'IEF', 'SHY'], score13612, t)]: 1 }; } },
  ],
  factor: [
    { id: 'per', pick: p => [`흑자 종목(PER이 플러스)`, `PER이 낮은 순`], needs: ['per'], name: '저PER', desc: '이익 대비 주가가 싼(PER이 낮은) 흑자 종목을 골라 같은 비중으로 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -pos(D.PER[k][t]), t, p.n) },
    { id: 'pbr', pick: p => [`자본이 플러스인 종목`, `PBR이 낮은 순`], needs: ['pbr'], name: '저PBR', desc: '순자산 대비 싸게 거래되는(PBR이 낮은) 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -pos(D.PBR[k][t]), t, p.n) },
    { id: 'mom', pick: p => [`12개월 주가가 있는 종목`, `최근 12개월(마지막 1개월 제외) 상승률이 높은 순`], name: '모멘텀(12-1)', desc: '최근 1개월을 뺀 지난 12개월 동안 가장 많이 오른 종목을 담습니다.', ps: [pN, pReb(1)], fn: p => t => topN(m121, t, p.n) },
    { id: 'lowvol', pick: p => [`12개월 주가가 있는 종목`, `월간 변동성이 낮은 순`], name: '저변동성', desc: '지난 12개월 동안 주가 출렁임이 가장 작았던 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -vol(k, t, 12), t, p.n) },
    { id: 'small', needs: ['cap', 'pbr', 'roe'], name: '소형주', desc: '시가총액 하위 몇 %를 소형주로 정하고, 그 안에서 고른 기준으로 순위를 매겨 상위 종목을 담습니다. 소형주는 수가 많아서 “그중 무엇을 고를지”가 성과를 크게 좌우해요.',
      ps: [{ k: 'pct', l: '소형주 범위(시가총액 하위)', type: 'sel', v: 20, opts: [[10, '하위 10%'], [20, '하위 20%'], [30, '하위 30%']] },
        { k: 'by', l: '그중 고르는 기준', type: 'sel', v: 'pbr', opts: [['pbr', 'PBR 낮은 순(싼 소형주)'], ['roe', 'ROE 높은 순(돈 잘 버는 소형주)'], ['mom', '1년 상승률 높은 순(강한 소형주)'], ['cap', '시가총액 작은 순(가장 작은 회사)']] }, pN, pReb(3)],
      pick: p => [`시가총액 하위 ${p.pct}%(소형주)만 남기기`, { pbr: 'PBR이 낮은 순(적자·자본잠식 제외)', roe: 'ROE가 높은 순', mom: '최근 12개월(마지막 1개월 제외) 상승률이 높은 순', cap: '시가총액이 작은 순' }[p.by]],
      fn: p => t => { const sm = capTop(t, -p.pct); if (!sm) return {}; const sc = { pbr: k => -pos(D.PBR[k]?.[t]), roe: k => D.ROE[k]?.[t], mom: k => m121(k, t), cap: k => -D.CAP[k]?.[t] }[p.by]; return topN(k => (sm.has(k) ? sc(k) : NaN), t, p.n); } },
    { id: 'multi', pick: p => [`가중치를 준 점수와 ‘최소 점수’·종목 필터를 통과한 종목만 남기기`, `종합점수(가중치를 준 점수들의 가중 평균)가 높은 순`], needs: SCORE_FIELDS, custom: true, name: '점수 조합(멀티팩터)', desc: '종목마다 가치·성장·수익성·안정성·모멘텀·배당 점수(0~100)를 매기고, 내가 정한 가중치로 종합점수를 만들어 상위 종목에 집중 투자합니다. 최소 점수로 마음에 들지 않는 종목을 걸러낼 수 있어요.', ps: [],
      fn: p0 => t => {
        const p = { w: { value: 1, growth: 1, quality: 1, safety: 1, momentum: 1 }, min: {}, n: 10, wt: 'eq', ...p0 };
        const rows = rankAt(t, p).slice(0, p.n);
        if (!rows.length) return {};
        const w = {};
        if (p.wt === 'score') { const s = rows.reduce((a, r) => a + r[1], 0); rows.forEach(r => (w[r[0]] = r[1] / s)); }
        else rows.forEach(r => (w[r[0]] = 1 / rows.length));
        return w;
      } },
    { id: 'screen', pick: p => [`입력한 조건(PER·PBR·ROE·PEG 등)을 모두 만족하는 종목만 남기기`, `고른 정렬 기준 순`], needs: ['per', 'pbr', 'roe', 'bps', 'eps', 'debt', 'cap', 'psr', 'fs', 'z'], name: '조건 검색(스크리너)', desc: 'PER·PBR·ROE·BPS·EPS·부채비율·시가총액 조건을 모두 만족하는 종목만 남긴 뒤, 정렬 기준 상위 종목을 같은 비중으로 담습니다. 칸을 비우면 그 조건은 쓰지 않습니다.',
      ps: [
        { k: 'perMax', l: 'PER 최대', v: 20, min: 0, max: 500, opt: true }, { k: 'pbrMax', l: 'PBR 최대', v: '', min: 0, max: 100, step: .1, opt: true },
        { k: 'roeMin', l: 'ROE 최소(%)', v: 10, min: -100, max: 200, opt: true }, { k: 'debtMax', l: '부채비율 최대(%)', v: '', min: 0, max: 2000, opt: true },
        { k: 'bpsMin', l: 'BPS 최소(달러)', v: '', min: 0, max: 10000, step: .1, opt: true }, { k: 'epsMin', l: 'EPS 최소(달러)', v: '', min: -1000, max: 10000, step: .1, opt: true },
        { k: 'capMin', l: '시가총액 최소(십억달러)', v: '', min: 0, max: 10000, opt: true },
        { k: 'pegMax', l: 'PEG 최대(린치)', v: '', min: 0, max: 10, step: .1, opt: true }, { k: 'psrMax', l: 'PSR 최대(피셔)', v: '', min: 0, max: 100, step: .1, opt: true },
        { k: 'grahamMax', l: '그레이엄 비율 최대', v: '', min: 0, max: 10, step: .1, opt: true }, { k: 'fsMin', l: 'F-스코어 최소(0~9)', v: '', min: 0, max: 9, opt: true },
        { k: 'zMin', l: 'Z-스코어 최소(알트만)', v: '', min: -10, max: 20, step: .1, opt: true }, { k: 'rsMin', l: 'RS 레이팅 최소(1~99)', v: '', min: 1, max: 99, opt: true },
        { k: 'sort', l: '정렬 기준', type: 'sel', v: 'roe', opts: [['roe', 'ROE 높은 순'], ['per', 'PER 낮은 순'], ['pbr', 'PBR 낮은 순'], ['mom', '모멘텀(12-1) 높은 순'], ['cap', '시가총액 큰 순']] },
        pN, pReb(3)],
      fn: p => t => {
        const v = (src, k) => src[k]?.[t];
        const pass = k => (off(p.perMax) || v(D.PER, k) <= p.perMax) && (off(p.pbrMax) || v(D.PBR, k) <= p.pbrMax) && (off(p.roeMin) || v(D.ROE, k) >= p.roeMin)
          && (off(p.debtMax) || v(D.DEBT, k) <= p.debtMax) && (off(p.bpsMin) || v(D.BPS, k) >= p.bpsMin) && (off(p.epsMin) || v(D.EPS, k) >= p.epsMin) && (off(p.capMin) || v(D.CAP, k) >= p.capMin)
          && (off(p.pegMax) || peg(k, t) <= p.pegMax) && (off(p.psrMax) || v(D.PSR, k) <= p.psrMax) && (off(p.grahamMax) || graham(k, t) <= p.grahamMax)
          && (off(p.fsMin) || v(D.FS, k) >= p.fsMin) && (off(p.zMin) || v(D.Z, k) >= p.zMin) && (off(p.rsMin) || factorScores(t)[k]?.rs >= p.rsMin);
        const sc = { roe: k => v(D.ROE, k), per: k => -pos(v(D.PER, k)), pbr: k => -pos(v(D.PBR, k)), mom: k => m121(k, t), cap: k => v(D.CAP, k) }[p.sort] || (k => v(D.ROE, k));
        return topN(k => (pass(k) ? sc(k) : NaN), t, p.n);
      } },
    { id: 'magic', pick: p => [`이익수익률·자본수익률이 둘 다 있는 종목`, `두 지표 순위를 더한 값이 작은(좋은) 순`], needs: ['ey', 'roc'], name: '마법공식 원조(그린블랫)', desc: '이익수익률(영업이익÷기업가치) 순위와 자본수익률(영업이익÷투하자본) 순위를 더해, 합계 순위가 가장 좋은 종목을 담습니다. 조엘 그린블랫의 원래 방식에 가깝게 계산했어요.', ps: [{ ...pN, v: 20 }, pReb(12)],
      fn: p => t => { const a = rankOf((k, t) => D.EY[k]?.[t], t), b = rankOf((k, t) => D.ROC[k]?.[t], t); return topN(k => (k in a && k in b ? -(a[k] + b[k]) : NaN), t, p.n); } },
    { id: 'fscore', pick: p => [`F-스코어 ${p.fmin}점 이상`, `PBR이 낮은 순`], needs: ['fs', 'pbr'], name: 'F-스코어 저PBR(피오트로스키)', desc: '재무 건전성 F-스코어(0~9)가 기준 이상인 종목 중 PBR이 가장 낮은 종목을 담습니다. 싼 주식 중 재무가 좋아지는 회사만 고르는 원래 연구 방식이에요.', ps: [{ k: 'fmin', l: 'F-스코어 최소', v: 7, min: 0, max: 9 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => (D.FS[k]?.[t] >= p.fmin ? -pos(D.PBR[k]?.[t]) : NaN), t, p.n) },
    { id: 'graham', pick: p => [`Z-스코어 ${p.zmin} 미만(파산 위험) 제외`, `그레이엄 비율(√(PER×PBR÷22.5))이 낮은 순`], needs: ['per', 'pbr', 'z'], name: '그레이엄 가치', desc: '그레이엄 넘버(√(22.5×EPS×BPS)) 대비 주가가 가장 싼 종목을 담습니다. 파산 위험을 피하려고 Z-스코어가 기준 미만인 종목은 뺍니다.', ps: [{ k: 'zmin', l: 'Z-스코어 최소', v: 1.8, min: 0, max: 5, step: .1 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => { const z = D.Z[k]?.[t]; return Number.isFinite(z) && z < p.zmin ? NaN : -graham(k, t); }, t, p.n) },
    { id: 'peg', pick: p => [`흑자이면서 EPS가 1년 전보다 ${p.gmin}% 이상 늘어난 종목`, `PEG가 낮은 순`], needs: ['per', 'eps'], name: '저PEG(피터 린치)', desc: 'PER을 이익성장률로 나눈 PEG가 가장 낮은 종목을 담습니다. 린치는 PEG 1 이하를 성장 대비 싼 주식으로 봤어요.', ps: [{ k: 'gmin', l: 'EPS 성장률 최소(%)', v: 10, min: 0, max: 100 }, pN, pReb(3)],
      fn: p => t => topN((k, t) => { const e0 = D.EPS[k]?.[t], e1 = D.EPS[k]?.[t - 12]; return e1 > 0 && (e0 / e1 - 1) * 100 >= p.gmin ? -peg(k, t) : NaN; }, t, p.n) },
    { id: 'psr', pick: p => [`매출이 있는 종목`, `PSR이 낮은 순`], needs: ['psr'], name: '저PSR(켄 피셔)', desc: '시가총액을 매출로 나눈 PSR이 가장 낮은 종목을 담습니다. 이익이 잠시 나빠도 매출 대비 싼 회사를 찾는 방법이에요.', ps: [pN, pReb(3)],
      fn: p => t => topN((k, t) => -pos(D.PSR[k]?.[t]), t, p.n) },
    { id: 'canslim', pick: p => [`RS 레이팅 ${p.rsmin} 이상, 추세 조건 ${p.tmin}개 이상`, `RS 레이팅이 높은 순`], needs: [], name: 'RS 추세 추종(오닐·미너비니)', desc: '1년 주가 상승률이 상위권(RS 레이팅)이면서 미너비니 추세 조건(이동평균 정배열, 52주 고점 근처 등)을 많이 만족하는 종목을 담습니다.', ps: [{ k: 'rsmin', l: 'RS 레이팅 최소(1~99)', v: 80, min: 1, max: 99 }, { k: 'tmin', l: '추세 조건 최소(0~6)', v: 5, min: 0, max: 6 }, pN, pReb(1)],
      fn: p => t => { const sc = factorScores(t); return topN((k, t) => (sc[k]?.rs >= p.rsmin && trend(k, t) >= p.tmin ? sc[k].rs : NaN), t, p.n); } },
    { id: 'netnet', pick: p => [`시가총액 ÷ 순유동자산이 ${p.max} 이하`, `그 비율이 낮은 순(조건 맞는 종목이 적으면 그만큼만)`], needs: ['ncav'], name: '넷넷(벤저민 그레이엄)', desc: '시가총액이 순유동자산(유동자산 − 모든 부채)의 3분의 2 이하인, 청산가치보다 싼 종목을 담습니다. 조건에 맞는 종목이 적으면 그만큼만 담고 나머지는 현금으로 둬요.', ps: [{ k: 'max', l: '시가총액 ÷ 순유동자산 최대', v: .67, min: .1, max: 2, step: .01 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => { const x = D.NCAV[k]?.[t]; return x > 0 && x <= p.max ? -x : NaN; }, t, p.n) },
    { id: 'grahamdef', pick: p => [`그레이엄 7조건 중 ${p.min}개 이상 만족`, `그레이엄 비율이 낮은 순`], needs: ['per', 'pbr', 'eps', 'cap', 'cr', 'pos5', 'dy'], name: '방어적 투자자(벤저민 그레이엄)', desc: '그레이엄이 「현명한 투자자」에서 제시한 7가지 조건(충분한 규모, 유동비율 2 이상, 꾸준한 흑자, 배당, 이익 성장, PER 15 이하, PER×PBR 22.5 이하)을 많이 만족하는 종목 중 가장 싼 종목을 담습니다.', ps: [{ k: 'min', l: '조건 만족 최소(0~7)', v: 6, min: 0, max: 7 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => (grahamDef(k, t) >= p.min ? -graham(k, t) : NaN), t, p.n) },
    { id: 'buffett', pick: p => [`버핏식 4조건 중 ${p.min}개 이상 만족`, `이익수익률이 높은 순`], needs: ['roe5', 'debt', 'eps', 'per', 'ey'], name: '버핏식 우량주(근사)', desc: '최근 5년 중 4년 이상 ROE 15% 이상, 부채비율 100% 이하, 5년 전보다 이익 증가, PER 25 이하인 종목(버핏이 강조한 꾸준한 수익성·낮은 부채·합리적 가격) 중 이익수익률이 높은 종목을 담습니다.', ps: [{ k: 'min', l: '조건 만족 최소(0~4)', v: 4, min: 0, max: 4 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => (buffett(k, t) >= p.min ? (D.EY[k]?.[t] ?? 100 / D.PER[k]?.[t]) : NaN), t, p.n) },
    { id: 'supervalue', pick: p => [`시가총액 하위 20%(소형주)만 남기기`, `PER·PBR·PSR·PCR 순위 합이 작은 순`], needs: ['per', 'pbr', 'psr', 'pcr', 'cap'], name: '슈퍼밸류(강환국 근사)', desc: '시가총액 하위 20% 소형주 안에서 PER·PBR·PSR·PCR 순위를 더해 가장 싼 종목을 담습니다. PCR(영업현금흐름)은 미국만 있어 한국은 세 지표로 계산해요.', ps: [pN, pReb(3)],
      fn: p => t => { const small = capTop(t, -20); if (!small) return {}; const keep = k => small.has(k); const ranks = ['PER', 'PBR', 'PSR', 'PCR'].map(f => rankOf((k, t) => (keep(k) ? -pos(D[f][k]?.[t]) : NaN), t)).filter(r => Object.keys(r).length);
        return topN(k => (keep(k) && ranks.every(r => k in r) ? -ranks.reduce((a, r) => a + r[k], 0) : NaN), t, p.n); } },
    { id: 'newmagic', pick: p => [`GP/A(한국은 ROE)·PBR이 둘 다 있는 종목`, `두 순위 합이 작은 순`], needs: ['gpa', 'roe', 'pbr'], name: '신마법공식(강환국 근사)', desc: 'GP/A(매출총이익÷자산) 순위와 PBR 순위를 더해 가장 좋은 종목을 담습니다. 한국은 매출총이익이 없어 ROE로 대신해요.', ps: [pN, pReb(3)],
      fn: p => t => { const q = rankOf((k, t) => D.GPA[k]?.[t] ?? D.ROE[k]?.[t], t), b = rankOf((k, t) => -pos(D.PBR[k]?.[t]), t); return topN(k => (k in q && k in b ? -(q[k] + b[k]) : NaN), t, p.n); } },
    { id: 'divgrowth', pick: p => [`배당을 ${p.min}년 이상 연속으로 늘린 종목`, `배당수익률이 높은 순`], needs: ['dgy', 'dy'], name: '배당 성장(배당 귀족)', desc: '배당을 정해진 해 이상 연속으로 늘려 온 종목 중 배당수익률이 높은 종목을 담습니다. 미국에서는 25년 이상이면 배당 귀족이라 불러요(데이터가 2006년부터라 최대 약 19년까지 셀 수 있어요).', ps: [{ k: 'min', l: '배당 연속 증가 최소(년)', v: 5, min: 1, max: 19 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => (D.DGY[k]?.[t] >= p.min ? D.DY[k]?.[t] : NaN), t, p.n) },
    { id: 'acquirer', pick: p => [`영업이익이 플러스인 종목`, `인수자 배수가 낮은 순(이익수익률 높은 순)`], needs: ['ey'], name: '인수자 배수(토비아스 칼라일)', desc: '기업가치를 영업이익으로 나눈 인수자 배수가 가장 낮은, 회사를 통째로 사는 사람 입장에서 가장 싼 종목을 담습니다.', ps: [pN, pReb(3)],
      fn: p => t => topN((k, t) => (D.EY[k]?.[t] > 0 ? D.EY[k][t] : NaN), t, p.n) },
    { id: 'high52', pick: p => [`최근 12개월 주가가 모두 있는 종목`, `주가 ÷ 12개월 최고가가 높은 순`], needs: [], name: '52주 신고가 근접(조지·황)', desc: '주가가 최근 12개월 최고가에 가장 가까운 종목을 담습니다. 신고가 근처 종목이 계속 오르는 경향을 보인 조지·황(2004) 연구를 따른 모멘텀 전략이에요.', ps: [pN, pReb(1)],
      fn: p => t => topN((k, t) => high52(k, t), t, p.n) },
    { id: 'sector', pick: p => [`고른 업종 종목만 남기기`, `${{ mom: '최근 1년 상승률 높은 순', cap: '시가총액 큰 순', low: '12개월 변동성 낮은 순' }[p.mode]}`], market: 'us', needs: ['cap'], name: '업종 투자(다이렉트 인덱싱)', desc: '고른 업종(S&P 500 기준 분류) 안에서 성향에 맞게 종목을 골라 같은 비중으로 담습니다. 공격형은 최근 1년 많이 오른 종목, 중립형은 시가총액이 큰 대표 종목, 안정형은 덜 흔들리는 종목을 골라요.',
      ps: [{ k: 'sec', l: '업종', type: 'sel', v: 'Information Technology', opts: SECTORS }, { k: 'mode', l: '성향', type: 'sel', v: 'cap', opts: [['mom', '공격형(모멘텀)'], ['cap', '중립형(대표 종목)'], ['low', '안정형(저변동)']] }, { ...pN, v: 10 }, pReb(3)],
      fn: p => t => topN((k, t) => (D.SECTOR[k] !== p.sec ? NaN : p.mode === 'mom' ? m121(k, t) : p.mode === 'low' ? -vol(k, t, 12) : D.CAP[k]?.[t]), t, p.n) },
    { id: 'roe', pick: p => [`ROE가 있는 종목`, `ROE가 높은 순`], needs: ['roe'], name: '고ROE(우량주)', desc: '자기자본이익률(ROE)이 가장 높은 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => D.ROE[k]?.[t], t, p.n) },
    { id: 'vm', pick: p => [`흑자이면서 12개월 주가가 있는 종목`, `저PER 순위 + 모멘텀 순위 합이 작은 순`], needs: ['per'], name: '밸류+모멘텀 결합', desc: '저PER 순위와 모멘텀 순위를 더해 합산 순위가 높은 종목을 담습니다.', ps: [pN, pReb(3)],
      fn: p => t => { if (t < 12) return {}; const a = rankOf((k, t) => -pos(D.PER[k][t]), t), b = rankOf(m121, t); return topN(k => (k in a && k in b ? -(a[k] + b[k]) : NaN), t, p.n); } },
  ],
  tech: [
    { id: 'sma', name: '이동평균 추세', desc: '월말 가격이 N개월 이동평균 위면 보유, 아래면 단기채로 피신합니다(파버의 10개월 규칙).', ps: [pA, { k: 'n', l: '이동평균 기간(개월)', v: 10, min: 2, max: 24 }],
      fn: p => t => hold(p.a, D.P[p.a][t] > sma(p.a, t, p.n)) },
    { id: 'gc', name: '골든/데드 크로스', desc: '단기 이동평균이 장기 이동평균 위에 있으면 보유합니다.', ps: [pA, { k: 'f', l: '단기(개월)', v: 3, min: 1, max: 12 }, { k: 's', l: '장기(개월)', v: 12, min: 3, max: 36 }],
      fn: p => t => hold(p.a, sma(p.a, t, p.f) > sma(p.a, t, p.s)) },
    { id: 'rsi', name: 'RSI 역추세', desc: 'RSI가 매수선 아래로 떨어지면 사고, 매도선 위로 올라가면 팝니다. 그 사이에는 이전 상태를 유지합니다.', ps: [pA, { k: 'n', l: 'RSI 기간(개월)', v: 6, min: 2, max: 24 }, { k: 'lo', l: '매수선', v: 40, min: 5, max: 60 }, { k: 'hi', l: '매도선', v: 80, min: 50, max: 99 }],
      fn: p => { let h = true; return t => { const r = rsi(p.a, t, p.n); if (h && r > p.hi) h = false; else if (!h && r < p.lo) h = true; return hold(p.a, h); }; } },
    { id: 'bb', name: '볼린저 밴드 돌파', desc: '가격이 상단 밴드를 뚫으면 매수, 중심선(이동평균) 아래로 내려가면 매도합니다.', ps: [pA, { k: 'n', l: '기간(개월)', v: 12, min: 3, max: 36 }, { k: 'm', l: '밴드 폭(표준편차 배수)', v: 1, min: .5, max: 3, step: .1 }],
      fn: p => { let h = false; return t => { if (t < p.n) return { [D.CASH]: 1 }; const m = sma(p.a, t, p.n); let s = 0; for (let i = t - p.n + 1; i <= t; i++) s += (D.P[p.a][i] - m) ** 2; const up = m + p.m * Math.sqrt(s / p.n); if (!h && D.P[p.a][t] > up) h = true; else if (h && D.P[p.a][t] < m) h = false; return hold(p.a, h); }; } },
  ],
};

// 직접 조립 전략
export function customStrategy(u) {
  return t => {
    const c = u.c, r = [];
    if (c[0].on) r.push(D.P[u.a][t] > sma(u.a, t, +c[0].n));
    if (c[1].on) r.push(mom(u.a, t, 12) * 100 > +c[1].x);
    if (c[2].on) r.push(rsi(u.a, t, 6) < +c[2].x);
    if (c[3].on) r.push(vol(u.a, t, 6) * 100 < +c[3].x);
    const ok = !r.length || (u.logic === 'and' ? r.every(Boolean) : r.some(Boolean));
    return { [ok ? u.a : u.alt]: 1 };
  };
}
