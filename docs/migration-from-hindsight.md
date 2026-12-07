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
- 그래서 전역 설치는 `recall.firstPromptOnly: true` 로 세션마다 처음 한 번만 붙이고, 이후는 에이전트가 `context_recall` 로 찾는다. 대화 압축 뒤에는 다시 붙지 않는다(세션 id 가 같다).
