# Hindsight 에서 옮기기: 절차와 실측

2026-12-07. 한 PC 의 Hindsight(뱅크 4개, 문서 2,690개, 사실 약 2만 500개, 지식 페이지 265개)를 ALC 뱅크 하나로 옮기고, 같은 기록으로 두 시스템의 회상을 비교한 결과다.

## 절차

1. Hindsight 서버가 켜져 있는 동안 내보낸다(읽기만 함). 문서·지식 페이지가 JSONL·JSON 으로 남는다.
   ```sh
   python3 -I tools/migrate-hindsight/hindsight_export.py <내보낼 폴더> [http://127.0.0.1:8888/v1/default]
   ```
2. 먼저 `--dry-run` 으로 건수를 보고, 그다음 넣는다. 다시 돌려도 이미 있는 원문은 건너뛴다.
   ```sh
   node tools/migrate-hindsight/import_hindsight.mjs <내보낸 폴더> <BANK> --dry-run
   node tools/migrate-hindsight/import_hindsight.mjs <내보낸 폴더> <BANK>
   ```
   - `conversation:<uuid>` 문서: 그 세션의 Claude Code·Codex 원본 기록이 디스크에 있으면 원본을 `import-transcript` 와 같은 방식으로 넣는다(도구 한 줄 요약까지 남고, 이후 Stop 훅과 이어진다). 없으면 문서의 발화를 옮긴다.
   - `--since-raw`(기본 2026-12-04) 이후 바뀐 원본 기록 중 Hindsight 가 갖지 않은 세션도 넣는다.
   - Hermes 문서는 `hermes:<세션 id>`, 그 밖의 문서(initiative, correction, 넣은 문서)는 `note` 로 `hindsight:<문서 id>`, 지식 페이지는 `note` 로 `hindsight:page:<id>` 에 들어간다. 페이지는 LLM 이 만든 요약이라고 머리에 적는다.
   - 내용 없는 `survey-baseline` 표식은 넣지 않는다. Hindsight 가 LLM 으로 뽑은 사실(fact·observation)도 넣지 않는다: 같은 내용의 원문이 들어가기 때문이다.
3. 클라이언트를 ALC 로 바꾼 뒤(Hermes 는 게이트웨이 재시작 뒤) 1·2 를 한 번 더 돌려 그 사이에 쓰인 것을 넣고, Hindsight 서비스를 끈다. 데이터는 지우지 않는다.

## 옮긴 결과 (이 PC)

| Hindsight 문서 종류 | 수 | ALC |
|---|---|---|
| 코딩 세션 (`conversation:`) | 1,640 | 전부 (743 세션은 원본 기록으로) |
| Hermes 대화 | 77 | 전부 |
| initiative·correction·넣은 문서 | 767 | 전부 (`note`) |
| 지식 페이지 | 265 | 전부 (`note`) |
| 빈 표식 (`survey-baseline`) | 207 | 넣지 않음 |

뱅크: 원문 17만 9천 건(도구 줄 14만 4천), 세션 3,071, 476 MB. 가져오기 약 5분, LLM 호출 없음. 회상 0.13~0.19초.

## 새 질문 40개로 비교

조건: Hindsight 내보내기에서 고정 시드로 고른 문서(코딩 세션 28, Hermes 6, note 6)마다 Sonnet 5.5 가 질문·정답 하나를 만들었다. 문맥만 바꾸고 Haiku 5.5 가 답했고, Sonnet 5.5 가 조건을 모른 채 채점했다. 69문항 튜닝 세트와 겹치지 않는다. 스크립트: [bench/migrated-history/eval_memory.py](../bench/migrated-history/eval_memory.py).

| 조건 | 정답률 | 문맥 중앙값 (글자) | 확신 있게 틀린 답 |
|---|---|---|---|
| Hindsight recall 4k 토큰 | 67.5% | 12,492 | 6 |
| Hindsight recall 8k 토큰 | 67.5% | 24,659 | 7 |
| ALC focus 2000 | 55.0% | 6,266 | |
| ALC focus 4000 | 77.5% | 12,317 | 1 |
| ALC focus 8000 | 85.0% | 24,564 | 3 |

- 같은 문맥 크기에서 ALC 가 높았지만 유의하지 않다: 4k 끼리 p=0.45, 8k 끼리 p=0.09 (McNemar, 40문항).
- 질문이 원문에서 만들어졌으므로 원문을 낱말로 찾는 ALC 에 유리할 수 있다. Hindsight 는 LLM 이 다시 쓴 사실을 찾는다.

## 매 프롬프트 회상의 비용 → `firstPromptOnly`

최근 14일 Claude Code 프롬프트 2,447개(세션 48개)에 같은 회상을 돌렸다. 스크립트: [bench/migrated-history/injection_cost.mjs](../bench/migrated-history/injection_cost.mjs).

| 예산 | 프롬프트당 중앙값 | 세션당 중앙값 (매번) | 세션당 상위 10% (매번) | 세션당 (첫 프롬프트만) |
|---|---|---|---|---|
| 2000 | 5,903자 | 16,088자 | 401,037자 | 6,556자 |
| 4000 | 12,657자 | 32,431자 | 844,442자 | 13,157자 |
| 8000 | 26,218자 | 73,828자 | 1,763,735자 | 26,484자 |

- 프롬프트의 98.6%가 무엇이든 걸린다(가장 잘 맞은 원문 가중치 중앙값 2.8). `minWeight` 로는 대부분을 거르지 못한다.
- 그래서 0.4.0 부터 `recall.firstPromptOnly` 는 기본으로 켜져 있다.

## 세션 안에서 기억이 붙는 방식 (Hindsight 와 같다)

Hindsight 의 Claude Code 훅(`claude-hook.js`)도 프롬프트마다 실행되지만, 기억 내용은 세션마다 한 번만 붙였다. 다시 붙이는 설정 `autoInjectEveryTurns` 의 기본값은 `0`(다시 붙이지 않음)이었다. ALC 0.4.0 은 같은 방식으로 동작한다.

1. **첫 프롬프트:** 프롬프트로 뱅크를 검색해 결과를 붙인다. 붙인 뒤 `<ALC_HOME>/recalled/<bank>/<sha1(session)>` 에 표식 파일을 만든다. 걸린 것이 없으면 표식을 만들지 않으므로 다음 프롬프트에서 다시 검색한다.
2. **그다음 프롬프트:** 표식이 있으므로 검색하지 않는다. 기억 내용도 다시 붙이지 않는다.
3. **그다음 프롬프트마다:** 한 줄 안내 `<memory reminder>` 만 붙인다. 안내는 이 대화에 없는 지난 결정·이유·작업이 필요하면 `context_recall` 다음 `context_read` 를 쓰라고 말한다(Hermes 는 `alc_recall`, `alc_read`). Hindsight 가 매 턴 붙이던 한 줄(`N Hindsight pages cover this project: search them ...`)과 같은 역할이다.

세션 안의 기억은 세 가지로 쓰인다.

- **지금 대화:** 이미 에이전트의 문맥 안에 있으므로 다시 찾지 않는다.
- **지난 대화:** 에이전트가 필요할 때 도구로 찾는다. 3번의 안내가 이것을 일깨운다.
- **저장:** `import-transcript`(Stop 훅)가 매 턴 대화를 저장한다. 다음 세션의 1번에서 쓰인다.

자동으로 놓치는 경우는 하나다. 세션 중간에 주제를 완전히 바꾸면 새 주제의 기억이 자동으로 붙지 않는다. Hindsight 도 같았다. 대화 압축 뒤에도 세션 id 가 같으므로 다시 붙지 않는다.

| 설정 (`<ALC_HOME>/config.json` 의 `recall`) | 기본 | 뜻 |
|---|---|---|
| `firstPromptOnly` | `true` | `false` 면 매 프롬프트 회상한다(0.3.0 의 동작). CLI `--every-prompt` 도 같다 |
| `reminder` | `true` | `false` 면 2번 이후 프롬프트에 아무것도 붙이지 않는다. CLI `--no-reminder` 도 같다 |

세션 이름이 없는 호출(`--prompt` 만 주고 훅 JSON 의 `session_id` 도 `--session` 도 없는 경우)은 표식을 만들 수 없으므로 매번 회상한다. 벤치마크는 이 경로를 쓴다.

## 첫 프롬프트만 회상할 때 놓치는 것 (실측)

최근 14일 Claude Code 세션 28개(프롬프트 2개 이상)를 재현했다. 각 프롬프트 시각 이전의 기억만 검색했다(`until`). 두 번째 이후 프롬프트마다 다시 검색하고, 이 세션의 원문(이미 대화 안에 있음)과 첫 프롬프트에 붙은 원문을 뺐다. 남은 것이 "첫 프롬프트만 회상하면 놓치는 기억" 이다. 스크립트: [session_recall_extract.mjs](../bench/migrated-history/session_recall_extract.mjs), [judge_session_recall.py](../bench/migrated-history/judge_session_recall.py). 예산 8000, 원장 `focus`.

- 두 번째 이후 프롬프트 2,374개 중 98.1%(2,328개)에서 새 기억이 검색되었다. 붙었을 양의 중앙값은 프롬프트마다 25,283자다.
- 표본을 Sonnet 이 판정했다. 기준: **needed** = 답에 꼭 필요한 구체적 사실이고 최근 대화에 없다. **helpful** = 관련 배경이지만 없어도 바르게 답할 수 있다. **irrelevant** = 관계없거나 낱말만 겹친다.

| 표본 | needed | helpful | irrelevant |
|---|---|---|---|
| 첫 프롬프트 회상 (28) | 5 (18%) | 5 (18%) | 18 (64%) |
| 두 번째 이후, 놓친 기억 (120) | 1 (0.8%) | 26 (22%) | 93 (78%) |
| └ 가장 잘 맞은 원문 가중치 10 미만 (77) | 0 | 4 | 73 |
| └ 가중치 10 이상 (43) | 1 | 22 | 20 |

- Hindsight 시기 최근 30일의 Claude Code 세션 47개에서, 에이전트가 두 번째 이후 프롬프트에서 기억 검색·읽기 도구를 부른 횟수는 3,265 프롬프트 중 33번(1.0%, 세션 7개)이었다.

결론: 매 프롬프트 회상은 두 번째 이후 프롬프트마다 약 25,000자를 더 붙이지만, 꼭 필요했던 경우는 120개 중 1개였다. 그래서 첫 프롬프트만 회상을 기본으로 한다. 한계: 판정자는 프롬프트 앞의 4턴만 보았다(그 앞 대화에 이미 있던 사실도 needed 로 셀 수 있다). 판정자는 Sonnet 하나이고 표본은 120개다. needed 비율 0.8% 의 95% 신뢰 상한은 약 4.6% 다.
