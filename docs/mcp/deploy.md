# 배포와 제출

> 각 단계는 **대표 승인 후** 실행합니다. `axdraw-mcp.<계정>.workers.dev`는 이제 시험 서버가 아니라 **OpenAI 심사를 통과한 2.0.1 운영 서버**입니다. 이 브랜치의 삭제 기능과 2.1.0은 배포하지 않았습니다.

## 먼저 알아둘 것

- 이 브랜치를 기본 브랜치에 합치면 기존 자동 배포가 **axdraw.org를 다시 배포합니다.** 이제 여기에 [삭제 기능](deletion.md)이 들어 있어 **사이트 동작이 바뀝니다.** MCP Worker는 자동으로 배포되지 않습니다.
- **사이트를 먼저, MCP 서버를 나중에** 배포합니다. 순서가 바뀌어도 고장 나지는 않지만, 사이트가 준비될 때까지 삭제 링크가 나오지 않습니다.
- 문의 이메일과 `LEGAL_STATUS`는 Cloudflare에만 있습니다. `mcp/wrangler.toml`의 `keep_vars = true`가 배포할 때 이 값을 지킵니다. 배포 뒤 `/privacy`에 “초안” 표시가 다시 생기지 않았는지 확인합니다.
- Cloudflare **Workers 유료 요금제가 필요합니다.** 무료 요금제의 CPU 한도는 요청당 10ms인데, 보통 그림은 1.5~40ms, 가장 큰 그림(60노드)은 0.7초까지 걸렸습니다(개발 컴퓨터에서 측정). 현재 계정의 시험 배포에서는 가장 큰 그림도 끊기지 않았습니다.
- 기존 `axdraw` Worker와 같은 Cloudflare 계정에 배포해야 합니다.

## 1. 확인 (아무것도 올리지 않음)

```bash
npm ci && npm run build && cd mcp && npm ci && npm test
```

```bash
npm run deploy:check
```

## 2. MCP 서버 배포

`mcp/` 폴더에서 실행합니다. **승인된 운영 서버가 바로 바뀝니다.** axdraw.org는 바뀌지 않습니다. `npm test`의 “tools and instructions are exactly the approved 2.0.1”이 통과해야 승인된 도구 정의가 유지됩니다.

```bash
npx wrangler@4 deploy
```

확인할 것:

```bash
npx @modelcontextprotocol/inspector@2 --cli https://axdraw-mcp.<계정>.workers.dev/mcp --transport http --method tools/list
```

- 새 그림을 하나 만들어 링크를 엽니다.
- 새로 만든 라이브 방을 브라우저로 열어 둔 채 그림을 추가해 바로 보이는지 확인합니다. **서비스 바인딩을 거치는 WebSocket은 로컬에서만 확인했으므로 여기서 꼭 봐야 합니다.**
- Cloudflare 대시보드에서 CPU 시간을 확인합니다.
- ChatGPT, Codex, Claude에 이 주소를 등록해 [심사 사례 8개](review.md)를 직접 입력해 봅니다.

이 단계의 그림은 실제 axdraw.org 저장소에 만료 없이 남습니다. 가짜 내용만 씁니다.

2026-12-25 시험 배포에서 확인한 것:

| 항목 | 결과 |
|---|---|
| 도구 전체, 잘못된 링크와 키, 동시 그리기 6건 | 통과 (18개 확인) |
| 실제 axdraw.org를 연 브라우저와 같은 방에서 동시에 그리기 | 통과 (18개 확인) |
| 만든 그림의 모든 객체를 브라우저에서 편집 | 통과 (7개 확인) |
| 서비스 바인딩을 거치는 WebSocket | 양방향 동작 |
| 요청 제한 | 설정한 횟수에서 정확히 차단, 1분 뒤 해제 |
| CPU 시간 (요청 121건) | 중간값 6ms, 최대 97ms |
| 서버 로그 | 링크, 키, 그림 내용 없음 |
| 기존 `axdraw` Worker | 배포 전과 같음 |

같은 날 대표가 실제 앱에 연결해 확인한 것:

- ChatGPT: 아키텍처 생성(객체 22개), 마인드맵으로 변환(24개), 만든 도형을 브라우저에서 이동하고 실행 취소
- 라이브 방: 5단계 프로세스 추가, 마지막 단계 수정, 다시 읽어 반영 확인
- Claude: 도형 8개와 연결선 7개 생성

아직 확인하지 않은 것: Codex.

## 3. 공개 주소

재심사에 미치는 영향과 순서는 [domain.md](domain.md)에 있습니다. 진행하기로 하면 `mcp/wrangler.toml`에서 `[[routes]]` 세 줄의 주석을 풀고(`workers_dev = true`는 유지) 다시 배포합니다.

## 4. OpenAI 제출

1. [review.md](review.md)의 “제출 전에 채울 것”을 채웁니다.
2. 묶음을 만듭니다.

   ```bash
   cd mcp/plugin && zip -r ../axdraw-plugin.zip .
   ```

3. 플러그인 화면에 올리고 MCP 서버를 연결합니다. 도메인 확인값이 나오면 `mcp/` 폴더에서 넣습니다.

   ```bash
   npx wrangler@4 secret put OPENAI_APPS_CHALLENGE
   ```

   `https://mcp.axdraw.org/.well-known/openai-apps-challenge`가 그 값만 그대로 보여 주면 됩니다.

4. 도구 검사 결과를 확인하고 심사를 요청합니다. 승인돼도 공개는 따로 눌러야 합니다.

## 되돌리기

직전 버전으로:

```bash
npx wrangler@4 rollback
```

Durable Object를 추가하기 전의 버전(첫 시험 배포)으로는 돌아갈 수 없습니다.

완전히 내리기(axdraw.org와 이미 만든 그림에는 영향 없음):

```bash
npx wrangler@4 delete
```

## 운영

- `node mcp/scripts/refresh-egress.mjs`: OpenAI의 IP 목록 갱신. 한 달에 한 번 정도 실행하고 바뀌면 다시 배포합니다.
- `npx wrangler@4 tail axdraw-mcp`: 실시간 오류 확인. 예상 못 한 오류의 종류와 도구 이름만 나옵니다. tail에는 접속 IP 같은 요청 정보도 함께 보이므로 저장하지 않습니다.
- 도구의 이름, 입력, 설명을 바꾸면 심사가 끝난 뒤에는 OpenAI가 다시 검사합니다.
