# 배포와 제출

> 아래 2단계부터는 실제 서비스에 영향을 주므로 **대표 승인 후** 실행합니다. 지금까지 실행한 것은 1단계뿐입니다.

## 먼저 알아둘 것

- 이 브랜치를 기본 브랜치에 합치면 기존 자동 배포가 **axdraw.org를 다시 배포합니다.** 사이트 동작을 바꾸는 코드는 없습니다. MCP Worker는 자동으로 배포되지 않습니다.
- Cloudflare **Workers 유료 요금제가 필요합니다.** 무료 요금제의 CPU 한도는 요청당 10ms인데, 보통 그림은 1.5~40ms, 가장 큰 그림(60노드)은 0.7초까지 걸렸습니다(개발 컴퓨터에서 측정).
- 기존 `axdraw` Worker와 같은 Cloudflare 계정에 배포해야 합니다.

## 1. 확인 (아무것도 올리지 않음)

```bash
npm ci && npm run build && cd mcp && npm ci && npm test
```

```bash
npm run deploy:check
```

## 2. 시험 배포

`mcp/` 폴더에서 실행합니다. `https://axdraw-mcp.<계정>.workers.dev` 주소가 생기고 axdraw.org는 바뀌지 않습니다.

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

## 3. 공개 주소

`mcp/wrangler.toml`에서 다음을 바꾸고 다시 배포합니다.

1. `SUPPORT_EMAIL`에 문의 이메일
2. 정책 페이지를 승인했다면 `LEGAL_STATUS = "final"`
3. `[[routes]]` 세 줄의 주석 해제 (`mcp.axdraw.org`)

주소를 다르게 정하면 `mcp/plugin/`의 주소도 함께 바꿉니다.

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

완전히 내리기(axdraw.org와 이미 만든 그림에는 영향 없음):

```bash
npx wrangler@4 delete
```

## 운영

- `node mcp/scripts/refresh-egress.mjs`: OpenAI의 IP 목록 갱신. 한 달에 한 번 정도 실행하고 바뀌면 다시 배포합니다.
- `npx wrangler@4 tail axdraw-mcp`: 실시간 오류 확인. 예상 못 한 오류의 종류와 도구 이름만 나옵니다. tail에는 접속 IP 같은 요청 정보도 함께 보이므로 저장하지 않습니다.
- 도구의 이름, 입력, 설명을 바꾸면 심사가 끝난 뒤에는 OpenAI가 다시 검사합니다.
