# AXDraw MCP 서버

ChatGPT, Codex, Claude 같은 AI가 AXDraw에 그림을 그리게 해 주는 서버입니다. 결과는 이미지가 아니라 axdraw.org에서 바로 고칠 수 있는 도형, 글자, 화살표입니다.

| 문서 | 내용 |
|---|---|
| 이 문서 | 구조, 도구, 한도, 연결 방법, 테스트 |
| [security.md](security.md) | 암호 키가 어디까지 가는지, 무엇을 막고 무엇이 남는지 |
| [review.md](review.md) | 도구별 권한 표시와 근거, 심사용 사례, 데모 시나리오 |
| [deploy.md](deploy.md) | 배포 순서, 심사 제출 준비, 되돌리는 방법 |
| [design.md](design.md) | 왜 이렇게 만들었는지 |

> **시험 배포 단계입니다.** 임시 주소에서만 동작을 확인했습니다. 아래의 `mcp.axdraw.org`는 제안하는 주소이며, 승인 후에 만들어집니다.

## 구조

```
ChatGPT · Codex · Claude ──HTTPS /mcp──▶ axdraw-mcp Worker ──서비스 바인딩──▶ axdraw Worker (기존, 변경 없음)
                                         (mcp/src/worker.ts)                  /api/scenes, /api/rooms/:id/…
Claude Code 등 로컬 클라이언트 ──stdio──▶ node mcp/index.js ──HTTPS──────────▶ axdraw.org
```

- 원격과 로컬이 같은 코드(`mcp/src/core/`)를 씁니다. 도형 생성, 글자 폭, 화살표 연결, 암호화, 협업 병합은 앱의 `src/`에서 그대로 가져옵니다. 화이트보드를 다시 만들지 않았습니다.
- 원격 서버는 사이트와 **별도의 Worker**입니다. 공개 API만 쓰므로 사이트의 DB, 저장소, 비밀값에 접근할 권한이 없습니다. 이 Worker를 배포하거나 끄거나 지워도 axdraw.org에는 영향이 없습니다.
- 앱에서 바뀐 것은 `src/element/text.ts`에 추가한 함수 하나(`setMeasureContext`)입니다. 브라우저가 아닌 곳에서 글자 폭을 재기 위한 것이고 앱은 호출하지 않습니다.
- MCP 규격은 최신(2026-07-28)과 이전(2025-11-25 이하, `initialize`) 방식을 같은 주소에서 모두 받습니다. 공식 SDK `@modelcontextprotocol/server`를 씁니다.

## 도구

| 도구 | 하는 일 | 기존 그림 |
|---|---|---|
| `axdraw_create_drawing` | 새 그림을 만들고 링크를 준다. `link_type: "live"`면 함께 쓰는 새 캔버스 | 건드리지 않음 |
| `axdraw_draw_live` | `#room=` 캔버스에 추가 | 추가만 함 |
| `axdraw_read_drawing` | 객체 ID, 위치, 글자, 연결 관계 읽기 | 읽기만 함 |
| `axdraw_copy_drawing` | 바꾼 사본을 새 링크로 만들기 | 원본 유지 |
| `axdraw_update_live` | 지정한 객체를 옮기기, 고치기, 되살리기 | **바꿈** |
| `axdraw_delete_live` | 지정한 객체 지우기 | **지움** |

앞의 두 도구는 이전 버전의 이름과 입력을 그대로 받습니다. 바꾸거나 지우는 도구는 따로 나눠서 AI 앱에서 개별로 허용하거나 막을 수 있습니다. 캔버스를 통째로 비우는 기능은 없습니다.

결과에는 항상 `url`, `status`(`created` `drawn` `already_drawn` `updated` `deleted`), `objects`(ID, 종류, 위치, 크기), `warnings`가 들어 있습니다. 수정과 삭제는 그대로 다시 부르면 되돌아가는 `undo`도 함께 줍니다.

### 그리는 두 가지 방법

- **`diagram`**: 노드와 연결만 주면 배치, 간격, 줄바꿈, 색, 화살표 경로를 서버가 정합니다. `flowchart`, `mindmap`, `architecture`, `process`를 지원합니다. `style`로 테마, 글꼴, 색, 손그림 정도, 연결선 모양, 간격을 바꿀 수 있습니다.
- **`elements`**: 좌표를 직접 지정합니다. 사각형, 타원, 마름모, 글자, 선, 화살표, 자유 그리기, 프레임을 지원하고 크기, 회전, 글꼴, 색, 라벨, 연결(`from`/`to`), 그룹을 지정할 수 있습니다.

입력 예시는 [`mcp/examples/`](../../mcp/examples)에 있습니다. 실제 결과는 다음과 같습니다.

| | |
|---|---|
| ![AI 에이전트 아키텍처](images/architecture-ai-agent.webp) | ![환불 흐름도](images/flowchart-refund.webp) |
| ![마인드맵](images/mindmap-ai-adoption.webp) | ![사람이 그린 상자가 있는 라이브 방에 추가한 5단계](images/live-room.webp) |
| ![흐름도를 읽어 마인드맵으로 바꾼 결과](images/flowchart-as-mindmap.webp) | ![모든 요소 종류](images/elements-everything.webp) |

지원하지 않는 것: 이미지 넣기, 계정에 저장된 그림 열기, 수업 게시판, 참여 코드(`/j/123456`), PNG 내보내기.

## 규칙

**ID와 재시도.** 라이브 방에 그린 객체의 ID는 요청 내용(또는 `request_id`)에서 계산합니다. 응답을 못 받아 같은 요청을 다시 보내도 두 번 그려지지 않고 `already_drawn`과 같은 ID가 돌아옵니다. 일부러 하나 더 그리려면 새 `request_id`를 줍니다.

**동시 편집.** 방에 그릴 때는 저장된 그림을 읽고, 접속한 사람들의 최신 화면을 받아 합친 다음, 저장하고 나서 알립니다. 그사이 다른 사람이 저장했으면 다시 합쳐서 최대 6번 시도합니다. 같은 객체를 동시에 고쳤으면 앱과 같은 규칙(나중 버전이 이김)을 따르고 결과의 `warnings`로 알려 줍니다.

**배치.** `position`을 주지 않으면 다이어그램은 기존 그림 옆이나 아래의 빈 곳에 놓입니다. `elements`는 지정한 좌표에 그대로 놓이며, 서로 어중간하게 겹치면 경고합니다.

**한도.**

| 항목 | 한도 |
|---|---|
| 요청 크기 | 512 KB |
| 한 번에 그리는 요소 / 고치는 객체 / 지우는 객체 | 200 / 200 / 1,000 |
| 다이어그램 노드 / 연결 / 구역 | 60 / 120 / 20 |
| 좌표 / 크기 | ±100,000 / 20,000 |
| 글자(요소 하나 / 라벨 / 한 번에) | 2,000 / 500 / 40,000자 |
| 선의 점(하나 / 한 번에) | 500 / 5,000 |
| 다룰 수 있는 기존 그림 | 8 MB, 요소 5,000개 |
| 호출 / 그중 쓰기 | 사용자당 분당 120 / 30회, 같은 AI 회사 전체로 분당 3,000 / 600회 |

값은 [`limits.ts`](../../mcp/src/core/limits.ts)와 [`worker.ts`](../../mcp/src/worker.ts)에 있습니다.

**오류.** 도구 오류는 `코드: 설명` 형식이며, AI가 다음에 할 일을 알 수 있게 씁니다.

| 코드 | 뜻 |
|---|---|
| `INVALID_INPUT` | 입력이 규칙에 맞지 않음 |
| `INVALID_LINK` / `WRONG_KEY` | 링크가 잘렸거나 키가 맞지 않음 |
| `LINK_NOT_ALLOWED` | AXDraw가 아닌 주소, 또는 다루지 않는 종류의 링크 |
| `NOT_FOUND` / `UNKNOWN_IDS` | 그림이나 객체가 없음 |
| `LOCKED` | 캔버스에서 잠근 객체 |
| `TOO_LARGE` / `RATE_LIMITED` | 한도 초과 |
| `CONFLICT` / `UNAVAILABLE` | 저장하지 못함. 아무것도 바뀌지 않았으니 잠시 뒤 다시 시도 |

## 연결하기

로컬(지금 바로 사용 가능, Node 20 이상):

```bash
claude mcp add axdraw -- node /path/to/axdraw/mcp/index.js
```

원격(배포한 뒤):

```bash
claude mcp add --transport http axdraw https://mcp.axdraw.org/mcp
```

```bash
codex mcp add axdraw --url https://mcp.axdraw.org/mcp
```

ChatGPT는 플러그인 화면에서 사용자 지정 MCP 서버를 추가하고 같은 주소를 인증 없음으로 등록합니다.

로컬 서버를 직접 운영하는 AXDraw에 붙이려면 `AXDRAW_ORIGIN=https://내주소`를 지정합니다. 도구 호출로는 이 주소를 바꿀 수 없습니다.

## 개발과 테스트

```bash
npm ci && npm run build && cd mcp && npm ci
```

```bash
npm test
```

`npm test`는 타입 검사 후 아홉 묶음을 동시에 실행합니다(1분 안팎). 사이트의 실제 Worker와 MCP Worker를 임시 저장소로 로컬에 띄우며 axdraw.org에는 접속하지 않습니다. Chromium 위치는 `PLAYWRIGHT_CHROMIUM`, 스크린샷을 저장할 폴더는 `SHOTS`로 지정합니다.

| 묶음 | 확인하는 것 |
|---|---|
| `unit` | 배치(무작위 다이어그램 240개에서 도형을 관통하는 선 0개), 수정과 되돌리기, 링크 검사, 장애 상황, 심사 자료의 형식 |
| `protocol` | 공식 SDK 클라이언트(신·구 규격), 원시 JSON-RPC 오류, 요청 제한, stdio |
| `rooms` | 라이브 추가·수정·삭제·되돌리기, 잘못된 링크와 키, 동시 요청, 로그에 비밀이 없는지 |
| `deletion` | 소유자만 삭제, R2·KV·이력·참여 코드가 모두 비는지, 삭제 전후로 몰린 저장, 운영자 절차, 계정 캔버스 |
| `inspector` | 공식 MCP Inspector로 HTTP와 stdio 확인 |
| `review` | 심사 사례 5개를 적힌 도구 그대로 실행 |
| `browser: shared drawings` | 만든 링크를 실제 브라우저로 열어 모든 객체를 선택, 이동, 되돌리기 |
| `browser: live room` | 사람이 그리는 중에 서버가 같은 방에 그리기 |
| `browser: deleting` | 방을 지운 뒤 참여자, 오프라인이던 사람, 새로 온 사람, 다른 기기가 되살리지 못하는지 |

`mcp/src`를 고치면 `npm run build`로 `mcp/build/stdio.mjs`를 다시 만들어 함께 커밋해야 합니다. 설치 없이 `node mcp/index.js`로 실행하기 위한 파일이며, `npm test`가 최신인지 검사합니다.
