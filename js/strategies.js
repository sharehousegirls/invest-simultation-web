// 전략 정의. fn(params) → (t → {자산: 비중})
// 새 전략을 추가하려면 해당 분류 배열에 객체 하나를 넣으면 된다.
import { D } from './data.js';
import { sma, mom, rsi, vol, score13612, best, topN, rankOf } from './engine.js';
import { rankAt, SCORE_FIELDS, peg, graham, trend, factorScores } from './scores.js';

const pA = { k: 'a', l: '대상 자산', type: 'asset', v: 'SPY' };
const pReb = v => ({ k: 'reb', l: '리밸런싱 주기', type: 'sel', v, opts: [[1, '매월'], [3, '분기'], [6, '반기'], [12, '매년']] });
const pN = { k: 'n', l: '보유 종목 수', v: 10, min: 3, max: 30 };
const hold = (a, ok) => (ok ? { [a]: 1 } : { [D.CASH]: 1 });
const m121 = (k, t) => (t < 12 ? NaN : D.P[k][t - 1] / D.P[k][t - 12] - 1);
const pos = v => (v > 0 ? v : NaN); // 적자 기업(PER 음수)은 제외
const off = x => x === '' || x == null || Number.isNaN(+x); // 빈 조건은 사용 안 함

export const STRATEGIES = {
  alloc: [
    { id: '6040', name: '60/40 포트폴리오', desc: '미국 주식 60%, 중기채 40%를 정해진 주기마다 원래 비중으로 되돌립니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .6, IEF: .4 }) },
    { id: 'aw', name: '올웨더(사계절)', desc: '주식 30%, 장기채 40%, 중기채 15%, 금 7.5%, 원자재 7.5%. 어떤 경제 국면에도 버티는 것을 목표로 합니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .3, TLT: .4, IEF: .15, GLD: .075, DBC: .075 }) },
    { id: 'pp', name: '영구 포트폴리오', desc: '주식·장기채·금·현금을 25%씩 똑같이 나눠 담습니다.', ps: [pReb(12)], fn: () => () => ({ SPY: .25, TLT: .25, GLD: .25, SHY: .25 }) },
    { id: 'gem', name: '듀얼 모멘텀(GEM)', desc: '미국 주식 12개월 수익률이 현금보다 높으면 미국·선진국 주식 중 더 강한 쪽에, 아니면 중기채에 전액 투자합니다.', ps: [],
      fn: () => t => (mom('SPY', t, 12) > mom('SHY', t, 12) ? { [mom('SPY', t, 12) >= mom('EFA', t, 12) ? 'SPY' : 'EFA']: 1 } : { IEF: 1 }) },
    { id: 'vaa', name: 'VAA(공격형 단순화)', desc: '공격 자산(미국·선진국·신흥국·리츠)의 모멘텀 점수(1·3·6·12개월 가중)가 모두 양수면 가장 강한 하나에, 하나라도 음수면 방어 자산(장기채·중기채·단기채) 중 최강에 투자합니다.', ps: [],
      fn: () => t => { const o = ['SPY', 'EFA', 'EEM', 'VNQ']; return o.every(k => score13612(k, t) > 0) ? { [best(o, score13612, t)]: 1 } : { [best(['TLT', 'IEF', 'SHY'], score13612, t)]: 1 }; } },
  ],
  factor: [
    { id: 'per', needs: ['per'], name: '저PER', desc: '이익 대비 주가가 싼(PER이 낮은) 흑자 종목을 골라 같은 비중으로 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -pos(D.PER[k][t]), t, p.n) },
    { id: 'pbr', needs: ['pbr'], name: '저PBR', desc: '순자산 대비 싸게 거래되는(PBR이 낮은) 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -pos(D.PBR[k][t]), t, p.n) },
    { id: 'mom', name: '모멘텀(12-1)', desc: '최근 1개월을 뺀 지난 12개월 동안 가장 많이 오른 종목을 담습니다.', ps: [pN, pReb(1)], fn: p => t => topN(m121, t, p.n) },
    { id: 'lowvol', name: '저변동성', desc: '지난 12개월 동안 주가 출렁임이 가장 작았던 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -vol(k, t, 12), t, p.n) },
    { id: 'small', needs: ['cap'], name: '소형주', desc: '시가총액이 가장 작은 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => -D.CAP[k][t], t, p.n) },
    { id: 'multi', needs: SCORE_FIELDS, custom: true, name: '점수 조합(멀티팩터)', desc: '종목마다 가치·성장·수익성·안정성·모멘텀·배당 점수(0~100)를 매기고, 내가 정한 가중치로 종합점수를 만들어 상위 종목에 집중 투자합니다. 최소 점수로 마음에 들지 않는 종목을 걸러낼 수 있어요.', ps: [],
      fn: p0 => t => {
        const p = { w: { value: 1, growth: 1, quality: 1, safety: 1, momentum: 1 }, min: {}, n: 10, wt: 'eq', ...p0 };
        const rows = rankAt(t, p).slice(0, p.n);
        if (!rows.length) return {};
        const w = {};
        if (p.wt === 'score') { const s = rows.reduce((a, r) => a + r[1], 0); rows.forEach(r => (w[r[0]] = r[1] / s)); }
        else rows.forEach(r => (w[r[0]] = 1 / rows.length));
        return w;
      } },
    { id: 'screen', needs: ['per', 'pbr', 'roe', 'bps', 'eps', 'debt', 'cap', 'psr', 'fs', 'z'], name: '조건 검색(스크리너)', desc: 'PER·PBR·ROE·BPS·EPS·부채비율·시가총액 조건을 모두 만족하는 종목만 남긴 뒤, 정렬 기준 상위 종목을 같은 비중으로 담습니다. 칸을 비우면 그 조건은 쓰지 않습니다.',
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
    { id: 'magic', needs: ['ey', 'roc'], name: '마법공식 원조(그린블랫)', desc: '이익수익률(영업이익÷기업가치) 순위와 자본수익률(영업이익÷투하자본) 순위를 더해, 합계 순위가 가장 좋은 종목을 담습니다. 조엘 그린블랫의 원래 방식에 가깝게 계산했어요.', ps: [{ ...pN, v: 20 }, pReb(12)],
      fn: p => t => { const a = rankOf((k, t) => D.EY[k]?.[t], t), b = rankOf((k, t) => D.ROC[k]?.[t], t); return topN(k => (k in a && k in b ? -(a[k] + b[k]) : NaN), t, p.n); } },
    { id: 'fscore', needs: ['fs', 'pbr'], name: 'F-스코어 저PBR(피오트로스키)', desc: '재무 건전성 F-스코어(0~9)가 기준 이상인 종목 중 PBR이 가장 낮은 종목을 담습니다. 싼 주식 중 재무가 좋아지는 회사만 고르는 원래 연구 방식이에요.', ps: [{ k: 'fmin', l: 'F-스코어 최소', v: 7, min: 0, max: 9 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => (D.FS[k]?.[t] >= p.fmin ? -pos(D.PBR[k]?.[t]) : NaN), t, p.n) },
    { id: 'graham', needs: ['per', 'pbr', 'z'], name: '그레이엄 가치', desc: '그레이엄 넘버(√(22.5×EPS×BPS)) 대비 주가가 가장 싼 종목을 담습니다. 파산 위험을 피하려고 Z-스코어가 기준 미만인 종목은 뺍니다.', ps: [{ k: 'zmin', l: 'Z-스코어 최소', v: 1.8, min: 0, max: 5, step: .1 }, pN, pReb(12)],
      fn: p => t => topN((k, t) => { const z = D.Z[k]?.[t]; return Number.isFinite(z) && z < p.zmin ? NaN : -graham(k, t); }, t, p.n) },
    { id: 'peg', needs: ['per', 'eps'], name: '저PEG(피터 린치)', desc: 'PER을 이익성장률로 나눈 PEG가 가장 낮은 종목을 담습니다. 린치는 PEG 1 이하를 성장 대비 싼 주식으로 봤어요.', ps: [{ k: 'gmin', l: 'EPS 성장률 최소(%)', v: 10, min: 0, max: 100 }, pN, pReb(3)],
      fn: p => t => topN((k, t) => { const e0 = D.EPS[k]?.[t], e1 = D.EPS[k]?.[t - 12]; return e1 > 0 && (e0 / e1 - 1) * 100 >= p.gmin ? -peg(k, t) : NaN; }, t, p.n) },
    { id: 'psr', needs: ['psr'], name: '저PSR(켄 피셔)', desc: '시가총액을 매출로 나눈 PSR이 가장 낮은 종목을 담습니다. 이익이 잠시 나빠도 매출 대비 싼 회사를 찾는 방법이에요.', ps: [pN, pReb(3)],
      fn: p => t => topN((k, t) => -pos(D.PSR[k]?.[t]), t, p.n) },
    { id: 'canslim', needs: [], name: 'RS 추세 추종(오닐·미너비니)', desc: '1년 주가 상승률이 상위권(RS 레이팅)이면서 미너비니 추세 조건(이동평균 정배열, 52주 고점 근처 등)을 많이 만족하는 종목을 담습니다.', ps: [{ k: 'rsmin', l: 'RS 레이팅 최소(1~99)', v: 80, min: 1, max: 99 }, { k: 'tmin', l: '추세 조건 최소(0~6)', v: 5, min: 0, max: 6 }, pN, pReb(1)],
      fn: p => t => { const sc = factorScores(t); return topN((k, t) => (sc[k]?.rs >= p.rsmin && trend(k, t) >= p.tmin ? sc[k].rs : NaN), t, p.n); } },
    { id: 'roe', needs: ['roe'], name: '고ROE(우량주)', desc: '자기자본이익률(ROE)이 가장 높은 종목을 담습니다.', ps: [pN, pReb(3)], fn: p => t => topN((k, t) => D.ROE[k]?.[t], t, p.n) },
    { id: 'vm', needs: ['per'], name: '밸류+모멘텀 결합', desc: '저PER 순위와 모멘텀 순위를 더해 합산 순위가 높은 종목을 담습니다.', ps: [pN, pReb(3)],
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
