# mcp.axdraw.org 전환 검토

> 검토만 했습니다. DNS, Worker, 승인본은 바꾸지 않았습니다. 규정은 2026-12-25에 공식 문서에서 읽었습니다.

## 결론

- **지금 주소(workers.dev)를 끄지 않고 새 주소를 추가하면** 승인본에는 영향이 없습니다. Cloudflare는 한 Worker에 두 주소를 함께 둘 수 있습니다.
- **OpenAI에 등록된 주소를 바꾸는 일은 별도 절차입니다.** 새 앱을 만들 필요는 없어 보이지만, 전체 재심사가 붙는지는 문서에 없습니다.
- **Claude 등록은 새 주소를 정한 뒤가 낫습니다.** 등록 후 주소를 바꾸면 Anthropic에 알려야 하고 재심사 대상이 될 수 있습니다.

## OpenAI

| 바꾸는 것 | 문서에 적힌 절차 | 재심사 |
|---|---|---|
| 서버 코드만(도구 정의 그대로) | 배포만 하면 됨. “You don't need to scan, submit, or publish a new version if the change preserves the published contract.” | 없음 |
| 서버 주소 | “stage the new URL on the existing plugin and test the connection.” 필요하면 도메인 확인. 공개하면 기존 설치도 새 주소로 바뀜 | **명시되지 않음** |
| 도구 이름, 설명, 입력 형식 | 자동 검사를 통과할 때까지 이전 정의가 유지됨 | 자동 검사 |
| 소개 정보(홈페이지, 방침, 약관, 지원 주소) | 새 버전 초안을 만들어 다시 제출. 심사 중에도 현재 버전은 공개 상태 유지 | **있음** |

방침, 약관, 지원 페이지 주소도 workers.dev로 제출했다면 마지막 줄에 해당합니다. 주소를 완전히 옮기려면 재제출이 한 번 필요하다고 보는 것이 안전합니다.

출처: [제출](https://developers.openai.com/apps-sdk/deploy/submission), [심사 지침](https://developers.openai.com/apps-sdk/app-submission-guidelines). 제출 문서의 끝부분 약 3분의 1은 요약으로만 확인했습니다.

**먼저 확인할 것:** OpenAI 플러그인 화면에서 주소를 staged로 넣을 때 재심사 안내가 뜨는지 봅니다. 공개를 누르기 전까지 현재 버전은 그대로입니다. 또는 OpenAI 지원에 문의합니다.

## Claude

- 로그인 없는 서버도 공개 데이터라면 받습니다. “no authentication for public data”
- “The MCP server domain should match your service.” axdraw.org 서비스라면 workers.dev보다 mcp.axdraw.org가 맞습니다.
- 등록 후 “connected endpoints” 등 중요한 변경은 알려야 하며 “may be subject to re-review”입니다.
- 도구마다 `title`과 `readOnlyHint` 또는 `destructiveHint`가 있어야 합니다. 지금 도구는 모두 갖고 있습니다.
- 개인정보처리방침이 없거나 불완전하면 바로 거절됩니다. 예시 요청 3개 이상과 시험용 자료도 필요합니다.

출처: [제출](https://claude.com/docs/connectors/building/submission), [심사 기준](https://claude.com/docs/connectors/building/review-criteria.md), [정책](https://support.claude.com/en/articles/13145358).

## 권하는 순서

각 단계는 승인 후에 합니다.

1. 사이트(axdraw.org)에 삭제 기능을 배포합니다. 승인된 MCP 서버는 그대로 둡니다.
2. 같은 `axdraw-mcp` Worker에 `mcp.axdraw.org`를 **추가**합니다. `workers_dev = true`는 유지합니다. 승인본의 주소와 응답은 바뀌지 않습니다.
3. OpenAI 화면에서 새 주소를 staged로 넣고, 재심사 안내를 확인한 뒤 진행할지 정합니다.
4. mcp.axdraw.org 주소로 Claude에 제출합니다.
5. OpenAI가 새 주소로 옮겨진 것을 확인하고, 옛 주소는 개인적으로 등록한 사람들을 위해 몇 달 더 둡니다.

## 기술 확인

- 코드는 주소에 묶여 있지 않습니다. 요청받은 주소를 그대로 씁니다.
- 요청 제한은 Worker 단위라 두 주소가 횟수를 함께 셉니다.
- 도메인 확인값(`OPENAI_APPS_CHALLENGE`)은 하나이고 모든 주소에서 같은 값을 보여 줍니다. OpenAI가 새 주소에 **다른 값**을 주면, 바꾸는 순간 옛 주소의 값이 사라집니다. 그때는 주소별로 값을 두도록 먼저 고쳐야 합니다.
- `mcp/plugin/`의 주소는 처음부터 mcp.axdraw.org로 적혀 있어 승인본에 제출된 주소와 다릅니다. 이 묶음을 그대로 올리면 주소 변경이 됩니다.
