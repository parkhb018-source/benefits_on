# -*- coding: utf-8 -*-
"""신고 기준 데이터 점검 스크립트
사용법:  python validate.py            (오늘 날짜 기준)
         python validate.py 2026-12-01 (날짜를 지정해서 확인일 경과 점검)
JSON 파일을 고친 뒤 배포하기 전에 한 번 실행하세요."""
import json, re, sys, datetime, pathlib

here = pathlib.Path(__file__).parent
load = lambda n: json.loads((here / n).read_text(encoding="utf-8"))
plat, chk, typ, tpl = load("platforms.json"), load("checklist.json"), load("types.json"), load("templates.json")
today = datetime.date.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else datetime.date.today()
errors, warnings = [], []

pids = {p["id"] for p in plat["platforms"]}
for p in plat["platforms"]:
    pol = p["policy"]
    if pol["confidence"] not in plat["confidenceLegend"]:
        errors.append(f'{p["id"]}: confidence 값이 목록에 없음')
    if pol["confidence"] == "high" and not (pol.get("officialUrl") or pol.get("officialUrlNote")):
        errors.append(f'{p["id"]}: 공식 링크나 안내 문구가 없음')
    vd = pol.get("verifiedDate")
    if vd is None:
        warnings.append(f'{p["id"]}: 공식 확인일이 없음 (confidence={pol["confidence"]})')
    else:
        age = (today - datetime.date.fromisoformat(vd)).days
        if age > plat["staleAfterDays"]:
            warnings.append(f'{p["id"]}: 확인한 지 {age}일 지남 (기준 {plat["staleAfterDays"]}일). 공식 정책을 다시 확인하세요')
    for k in ("strength",):
        s = p["request"]["notAccepted"][k]
        if s not in plat["strengthLegend"]:
            errors.append(f'{p["id"]}: notAccepted.strength 값이 목록에 없음')
    # 답글 글자 수 한도(replyLimit)·답글 규칙 한 줄(replyRules) — 답변 화면 글자 수 막대와 첫 화면 앱 규칙 줄
    lim = p.get("replyLimit")
    if not isinstance(lim, dict):
        errors.append(f'{p["id"]}: replyLimit 없음')
    else:
        if not (isinstance(lim.get("chars"), int) and lim["chars"] > 0): errors.append(f'{p["id"]}: replyLimit.chars 는 1 이상의 정수')
        if not lim.get("basis"): errors.append(f'{p["id"]}: replyLimit.basis(근거) 없음')
        if lim.get("confidence") not in plat["confidenceLegend"]: errors.append(f'{p["id"]}: replyLimit.confidence 값이 목록에 없음')
        if lim.get("sourceUrl") is not None and not str(lim["sourceUrl"]).startswith("https://"): errors.append(f'{p["id"]}: replyLimit.sourceUrl 은 https:// 로 시작')
        if lim.get("verifiedDate") is None:
            warnings.append(f'{p["id"]}: replyLimit 확인일이 없음 (confidence={lim.get("confidence")})')
        else:
            try: datetime.date.fromisoformat(lim["verifiedDate"])
            except ValueError: errors.append(f'{p["id"]}: replyLimit.verifiedDate 날짜 형식 오류')
    rules = p.get("replyRules")
    if not isinstance(rules, list):
        errors.append(f'{p["id"]}: replyRules 는 배열(없으면 [])')
    else:
        for r in rules:
            if not (isinstance(r, dict) and r.get("text")): errors.append(f'{p["id"]}: replyRules 항목에 text 없음')
            elif not str(r.get("sourceUrl", "")).startswith("https://"): errors.append(f'{p["id"]}: replyRules "{r["text"]}" 출처(sourceUrl) 없음')

ids = [i["id"] for i in chk["items"]]
if len(ids) != len(set(ids)): errors.append("checklist: id 중복")
for it in chk["items"]:
    for b in it["basis"]:
        if b["platformId"] not in pids: errors.append(f'checklist {it["id"]}: 없는 플랫폼 {b["platformId"]}')
        if b["strength"] not in plat["strengthLegend"]: errors.append(f'checklist {it["id"]}: strength 값 오류')
    for bad in ("허위", "거짓"):
        if bad in it["text"]: errors.append(f'checklist {it["id"]}: 단정 표현 "{bad}" 사용')

tids = {t["id"] for t in typ["types"]}
if len(tids) != 15: errors.append(f"types: 유형이 {len(tids)}개 (15개여야 함)")
for t in typ["types"]:
    if t["reportStatus"] not in typ["reportStatuses"]: errors.append(f'types {t["id"]}: reportStatus 오류')
    if t["reportStatus"] == "not_target" and t["match"]["type"] == "dictionary":
        errors.append(f'types {t["id"]}: 욕설 유형에 not_target을 쓸 수 없음')
for s in typ.get("reportCandidateStatuses", []):
    if s not in typ["reportStatuses"]: errors.append(f'types reportCandidateStatuses: "{s}"가 reportStatuses에 없음')
t14 = next(t for t in typ["types"] if t["id"] == "T14")["match"]["keywords"]
for g in typ["classification"]["positiveGuards"]["before"]:
    for k in g["keywords"]:
        if k not in t14: errors.append(f'positiveGuards: "{k}"가 T14 키워드에 없음')
for g in typ["classification"]["positiveGuards"]["after"]:
    for k in g.get("appliesTo", []):
        if k not in t14: errors.append(f'positiveGuards.after: "{k}"가 T14 키워드에 없음')
pr = [t["priority"] for t in typ["types"]]
if len(pr) != len(set(pr)): errors.append("types: priority 중복")

blank_tokens = {b["token"] for b in tpl["blanks"]}
tpl_ids = {t["typeId"] for t in tpl["templates"]}
if tpl_ids != tids: errors.append(f"templates: 유형과 불일치 {tpl_ids ^ tids}")
tone_ids = [x["id"] for x in tpl["tones"]]
emoji_token, emoji_types = tpl["emoji"]["token"], set(tpl["emoji"]["allowedTypes"])
if emoji_types - tids: errors.append(f"emoji.allowedTypes: 없는 유형 {emoji_types - tids}")
n_texts = 0
for t in tpl["templates"]:
    for tone in tone_ids:
        texts = t.get(tone)
        if not isinstance(texts, list) or not texts or not all(isinstance(s, str) and s for s in texts):
            errors.append(f'templates {t["typeId"]}/{tone}: 문안이 1개 이상인 문자열 배열이 아님')
            continue
        for i, text in enumerate(texts, 1):
            n_texts += 1
            where = f'templates {t["typeId"]}/{tone}#{i}'
            for tok in re.findall(r"\[[^\]]+\]", text):
                if tok == emoji_token:
                    if t["typeId"] not in emoji_types: errors.append(f"{where}: {tok}은 emoji.allowedTypes 유형에서만 사용")
                elif tok not in blank_tokens: errors.append(f"{where}: 목록에 없는 빈칸 {tok}")
            for bad in ("허위", "거짓"):
                if bad in text: errors.append(f'{where}: 단정 표현 "{bad}" 사용')
for type_id, hidden in tpl.get("hiddenTones", {}).items():
    if type_id not in tids: errors.append(f"hiddenTones: 없는 유형 {type_id}")
    for tone in hidden:
        if tone not in tone_ids: errors.append(f"hiddenTones {type_id}: 없는 말투 {tone}")


# ---- 욕설·모욕 사전 점검 ----
abuse = load("abuse-words.json")
cats = set(abuse["categories"])
for e in abuse["entries"]:
    if e["category"] not in cats: errors.append(f'abuse {e["term"]}: category 오류')
    if e["severity"] not in (1, 2, 3): errors.append(f'abuse {e["term"]}: severity 오류')
    if e.get("pattern"):
        try: re.compile(e["pattern"])
        except re.error as ex: errors.append(f'abuse {e["term"]}: 정규식 오류 {ex}')
for t in typ["types"]:
    if t["match"]["type"] == "dictionary" and not (here / t["match"]["dictionaryFile"]).exists():
        errors.append(f'types {t["id"]}: 사전 파일 {t["match"]["dictionaryFile"]} 없음')
sys.path.insert(0, str(here))
n_cases = 0
try:
    import abuse_check
    n_cases, fails = abuse_check.run_tests()
    for f in fails: errors.append("abuse 시험 실패: " + f)
except Exception as ex:
    errors.append(f"abuse 사전을 읽는 중 오류: {ex} (abuse-words.json의 pattern 항목을 확인하세요)")

n_classify = n_normalize = 0
try:
    import classify_check
    n_classify, cfails = classify_check.run_tests()
    for f in cfails: errors.append("분류 시험 실패: " + f)
    n_normalize, nfails = classify_check.run_normalize_tests()
    for f in nfails: errors.append("정규화 시험 실패: " + f)
except Exception as ex:
    errors.append(f"분류 시험을 실행하는 중 오류: {ex}")

print(f"기준일 {today} | 플랫폼 {len(pids)}개 · 체크리스트 {len(ids)}개 · 유형 {len(tids)}개 · 템플릿 {n_texts}개 · 욕설 사전 {len(abuse['entries'])}개 항목 · 시험 문장 {n_cases}개 · 분류 시험 {n_classify}개 · 정규화 시험 {n_normalize}개")
for w in warnings: print("주의:", w)
for e in errors: print("오류:", e)
print("결과:", "통과" if not errors else f"오류 {len(errors)}건")
sys.exit(1 if errors else 0)
