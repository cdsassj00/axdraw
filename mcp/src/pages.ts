/**
 * The public pages a listing has to link to: what this is, privacy, terms,
 * support. Korean first, English below, no scripts, fonts or trackers.
 *
 * They are drafts until the operator approves them: LEGAL_STATUS = "final"
 * removes the banner and lets search engines in.
 */

export interface PageOptions {
  supportEmail: string;
  final: boolean;
  siteOrigin: string;
}

interface Page {
  title: string;
  body: (options: PageOptions) => string;
}

const escape = (value: string) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const mail = ({ supportEmail }: PageOptions) =>
  supportEmail ? `<a href="mailto:${escape(supportEmail)}">${escape(supportEmail)}</a>` : `<mark>[문의 이메일 미정 / contact e-mail to be decided]</mark>`;

const HOME: Page = {
  title: "AXDraw for AI assistants",
  body: ({ siteOrigin }) => `
<h1>AI에게 말해서 그리는 화이트보드</h1>
<p>ChatGPT, Codex, Claude에서 “우리 서비스 구조를 그려줘”라고 말하면 <a href="${siteOrigin}">AXDraw</a>에서 바로 고칠 수 있는 그림이 만들어집니다. 그림 파일이 아니라 도형·글자·화살표가 하나하나 살아 있는 그림입니다.</p>
<h2>연결 주소</h2>
<p><code id="endpoint">/mcp</code> 앞에 이 사이트의 주소를 붙인 것이 MCP 서버 주소입니다. 로그인은 필요 없습니다.</p>
<h2>할 수 있는 일</h2>
<ul>
<li>흐름도, 마인드맵, 시스템 구성도, 프로세스 맵을 새로 그리기</li>
<li>함께 보고 있는 실시간 캔버스에 그림 추가하기</li>
<li>공유받은 그림을 읽고, 바꾼 사본 만들기</li>
<li>요청한 도형만 골라 옮기거나 고치거나 지우고, 되돌리기</li>
</ul>
<section lang="en"><h2>In English</h2>
<p>Ask ChatGPT, Codex or Claude for a diagram and get a drawing you can edit in <a href="${siteOrigin}">AXDraw</a>: real shapes, text and connectors, not a picture. The MCP endpoint is <code>/mcp</code> on this host; no account is needed.</p></section>
<nav><a href="/privacy">개인정보처리방침 · Privacy</a> <a href="/terms">이용약관 · Terms</a> <a href="/support">지원 · Support</a></nav>`,
};

const PRIVACY: Page = {
  title: "개인정보처리방침 · Privacy policy",
  body: (options) => `
<h1>개인정보처리방침</h1>
<p>이 방침은 AI 도우미(ChatGPT, Codex, Claude 등)에서 AXDraw를 쓰게 해 주는 연결 서비스(이하 “AI 연결 서비스”)에 적용됩니다. AXDraw 웹사이트의 계정, 결제, 뉴스레터 기능은 이 서비스가 다루지 않습니다.</p>
<h2>1. 처리하는 정보와 목적</h2>
<table>
<tr><th>정보</th><th>쓰는 곳</th><th>보관</th></tr>
<tr><td>그림 내용(글자, 도형, 위치, 색)</td><td>요청한 그림을 만들고, 읽고, 고치기 위해</td><td>AI 연결 서비스는 요청을 처리하는 동안만 메모리에 두고 저장하지 않습니다. 결과 그림은 암호화되어 AXDraw에 저장됩니다(3항).</td></tr>
<tr><td>그림 링크와 그 안의 암호 키</td><td>링크로 지정한 그림을 열기 위해</td><td>요청을 처리하는 동안만. 기록(로그)이나 분석 도구에 남기지 않습니다.</td></tr>
<tr><td>접속 IP 주소, ChatGPT가 보내는 익명 사용자 식별값</td><td>과도한 요청을 막기 위해 1분 단위로 횟수를 셈</td><td>횟수를 세는 몇 분 동안 메모리에만. 둘 다 해시값으로 바꿔서 쓰고 저장하지 않습니다.</td></tr>
<tr><td>오류 종류와 도구 이름</td><td>고장 확인</td><td>내용, 링크, 키, IP 주소는 포함하지 않습니다. 저장하지 않고 운영자가 실시간으로만 볼 수 있습니다.</td></tr>
</table>
<p>이름, 이메일, 비밀번호, 결제 정보, 위치 정보, 대화 전체 내용은 요구하지도 수집하지도 않습니다. 그림에 넣은 글자는 그대로 저장되므로 비밀번호, 주민등록번호, 건강 정보, 결제 정보처럼 민감한 내용은 넣지 마세요.</p>
<h2>2. 암호 키를 다루는 방식</h2>
<p>AXDraw의 그림은 브라우저에서 암호화되고, 푸는 키는 링크의 # 뒤에만 있습니다. 브라우저로만 쓸 때는 AXDraw 서버가 이 키를 받지 않습니다. <strong>AI 연결 서비스를 쓰면 다릅니다.</strong> AI 도우미와 AI 연결 서비스가 그림을 읽고 쓰려면 링크와 키를 받아야 하므로, 처리하는 동안 두 곳 모두 그림 내용을 볼 수 있습니다. AI 도우미에게도 숨겨야 하는 그림의 링크는 붙여 넣지 마세요.</p>
<h2>3. AXDraw에 저장되는 것</h2>
<ul>
<li>새 그림과 사본은 암호화된 상태로 저장되며 <strong>정해진 만료 기간이 없습니다</strong>. 저장된 것만으로는 내용을 풀 수 없지만, 링크를 가진 사람은 누구나 열 수 있습니다.</li>
<li>실시간 캔버스의 변경은 그 캔버스에 암호화되어 저장되고, 지금 열어 둔 사람들에게 바로 전달됩니다. 지운 도형은 되돌리기와 동기화를 위해 ‘지워짐’ 표시로 암호화된 자료 안에 남습니다.</li>
<li><strong>직접 삭제:</strong> 새 그림이나 사본을 만들면 AI의 답에 비공개 삭제 링크가 함께 나옵니다. 열어서 확인하면 저장된 그림, 복구용 이전 버전, 참여 코드가 모두 지워지고 되돌릴 수 없습니다. 삭제 링크를 가진 사람은 그 그림을 지울 수 있으니 남에게 주지 마세요.</li>
<li><strong>삭제 요청:</strong> 삭제 링크가 없으면 지원 창구로 알려 주세요. 그림을 찾는 데에는 링크에서 쉼표 앞부분까지만 필요합니다. <strong>쉼표 뒤의 키는 보내지 마세요.</strong> 링크만으로는 만든 사람을 확인할 수 없어서, 먼저 링크를 막고 14일 동안 이의가 없으면 지웁니다. 급한 개인정보 노출은 바로 지웁니다.</li>
<li>삭제한 뒤에는 다시 저장되지 않도록 그림 번호, 삭제 시각, 확인용 해시값만 남깁니다. 다른 사람이 이미 저장한 사본과 AI 도우미의 대화 기록은 지울 수 없습니다.</li>
</ul>
<h2>4. 전달받는 곳</h2>
<ul>
<li>Cloudflare, Inc.: AI 연결 서비스와 AXDraw의 서버, 저장소</li>
<li>쓰고 계신 AI 도우미 회사(OpenAI, Anthropic 등): 요청과 결과(링크, 도형 번호, 글자)가 대화의 일부로 전달되며 그 회사의 방침을 따릅니다.</li>
<li>같은 링크를 가진 사람들: 그림을 볼 수 있고, 실시간 캔버스라면 고칠 수 있습니다.</li>
</ul>
<p>정보를 팔거나 광고에 쓰거나 AI 학습에 쓰지 않습니다. 결과 링크를 브라우저로 열면 AXDraw 웹사이트가 열리며, 웹사이트는 방문 통계(Google Analytics)와 글꼴 제공(Google Fonts, jsDelivr) 서비스에 접속합니다. 이때 # 뒤의 키는 그 서비스들에 보내지 않습니다.</p>
<h2>5. 이용자의 선택</h2>
<ul>
<li>AI 도우미의 설정에서 언제든 AXDraw 연결을 끊을 수 있습니다.</li>
<li>이미 있는 도형을 바꾸거나 지우는 도구는 따로 나뉘어 있어, AI 도우미에서 허용하지 않을 수 있습니다.</li>
<li>열람, 삭제, 문의: ${mail(options)}</li>
</ul>
<h2>6. 어린이</h2><p>만 14세 미만 어린이를 대상으로 하지 않습니다.</p>
<h2>7. 바뀔 때</h2><p>내용이 바뀌면 이 페이지에 바뀐 날짜와 함께 알립니다.</p>

<section lang="en"><h1>Privacy policy</h1>
<p>This policy covers the service that lets AI assistants (ChatGPT, Codex, Claude and others) use AXDraw. It does not handle the accounts, payments or newsletter of the AXDraw website.</p>
<h2>1. What is processed, and why</h2>
<table>
<tr><th>Data</th><th>Purpose</th><th>Kept</th></tr>
<tr><td>Drawing content (text, shapes, positions, colours)</td><td>To create, read and change the drawing you ask for</td><td>In memory for the length of the request, not stored by this service. The resulting drawing is stored encrypted by AXDraw (section 3).</td></tr>
<tr><td>Drawing links and the encryption key in them</td><td>To open the drawing you point to</td><td>For the length of the request. Never written to logs or analytics.</td></tr>
<tr><td>IP address and the anonymous user ID ChatGPT sends</td><td>Counting requests per minute to prevent abuse</td><td>A few minutes, in memory only. Both are hashed first and never stored.</td></tr>
<tr><td>Kind of error and tool name</td><td>Finding faults</td><td>Contains no content, link, key or IP address. Not stored; visible to the operator only live.</td></tr>
</table>
<p>We neither ask for nor collect names, e-mail addresses, passwords, payment details, location or your whole conversation. Text you put in a drawing is stored as is, so leave out sensitive information such as passwords, government IDs, health or payment data.</p>
<h2>2. How encryption keys are handled</h2>
<p>AXDraw drawings are encrypted in the browser and the key exists only after the # in the link. When you use only the browser, AXDraw's servers never receive it. <strong>Using this service is different:</strong> to read and write a drawing, your AI assistant and this service must receive the link with its key, so both can see the content while they work. Don't paste the link of a drawing that has to stay hidden from your AI assistant.</p>
<h2>3. What AXDraw stores</h2>
<ul>
<li>New drawings and copies are stored encrypted, <strong>with no fixed expiry</strong>. The stored data cannot be read on its own, but anyone with the link can open it.</li>
<li>Changes to a live canvas are stored encrypted with that canvas and sent at once to the people who have it open. Deleted objects stay in the encrypted data, marked as deleted, for undo and syncing.</li>
<li><strong>Deleting it yourself:</strong> when a new drawing or copy is made, the assistant's answer includes a private delete link. Opening and confirming it erases the stored drawing, its earlier recovery versions and its join codes, for good. Whoever has that link can delete the drawing, so keep it to yourself.</li>
<li><strong>Asking us:</strong> without a delete link, contact support. We need only the part of the link before the comma. <strong>Do not send the key after the comma.</strong> A link does not prove who made a drawing, so we first block it and erase it if nobody objects within 14 days. Urgent exposure of personal data is erased at once.</li>
<li>After a deletion we keep only the drawing's ID, the time and a verification hash, so that it cannot be saved again. Copies other people already saved, and your assistant's conversation history, are beyond our reach.</li>
</ul>
<h2>4. Who receives data</h2>
<ul>
<li>Cloudflare, Inc.: hosting and storage for this service and AXDraw</li>
<li>The company behind your AI assistant (OpenAI, Anthropic, …): requests and results (links, object IDs, text) are part of your conversation, under that company's policy</li>
<li>Anyone who has the same link: they can see the drawing and, on a live canvas, change it</li>
</ul>
<p>We do not sell data, use it for advertising or train AI on it. Opening a result in the browser opens the AXDraw website, which contacts Google Analytics for visit statistics and Google Fonts and jsDelivr for fonts. The key after the # is not sent to them.</p>
<h2>5. Your choices</h2>
<ul>
<li>Disconnect AXDraw at any time in your AI assistant's settings.</li>
<li>The tools that change or delete existing objects are separate, so you can decline them in your assistant.</li>
<li>Access, deletion, questions: ${mail(options)}</li>
</ul>
<h2>6. Children</h2><p>The service is not directed at children under 14.</p>
<h2>7. Changes</h2><p>Changes are announced on this page with their date.</p></section>`,
};

const TERMS: Page = {
  title: "이용약관 · Terms of use",
  body: (options) => `
<h1>이용약관</h1>
<h2>1. 서비스</h2><p>AI 연결 서비스는 AI 도우미의 요청을 받아 AXDraw에 그림을 만들고, 읽고, 고칩니다. 무료이며 계정이 필요 없습니다.</p>
<h2>2. 링크는 열쇠입니다</h2><p>그림 링크를 가진 사람은 누구나 그림을 열 수 있고, 실시간 링크를 가진 사람은 고칠 수도 있습니다. 함께 볼 사람에게만 나눠 주세요. 본인이 쓸 권한이 있는 링크만 사용해야 합니다.</p>
<h2>3. 결과를 확인하세요</h2><p>그림은 AI가 요청을 해석한 결과라서 틀리거나 빠진 내용이 있을 수 있습니다. 중요한 일에 쓰기 전에 직접 확인하세요. 실시간 캔버스의 수정과 삭제는 함께 보는 모든 사람에게 적용됩니다.</p>
<h2>4. 하면 안 되는 일</h2><ul><li>다른 사람의 캔버스를 허락 없이 읽거나 바꾸는 일</li><li>불법이거나 다른 사람의 권리를 침해하는 내용을 만들거나 퍼뜨리는 일</li><li>제한을 피해 지나치게 많은 요청을 보내거나 서비스를 방해하는 일</li></ul>
<h2>5. 그림의 권리</h2><p>그림의 권리는 만든 사람에게 있습니다. 서비스 제공에 필요한 처리(암호화 저장, 링크를 가진 사람에게 전달) 외에는 쓰지 않습니다.</p>
<h2>6. 제공과 책임</h2><p>서비스는 바뀌거나 멈출 수 있습니다. 중요한 그림은 AXDraw에서 파일로 저장해 두세요. 법이 허용하는 범위에서, 무료로 제공되는 이 서비스의 사용으로 생긴 간접 손해에는 책임지지 않습니다. 고의나 중대한 과실, 법으로 제한할 수 없는 책임은 예외입니다.</p>
<h2>7. 준거법</h2><p>대한민국 법을 따릅니다.</p>
<h2>8. 문의</h2><p>${mail(options)}</p>
<section lang="en"><h1>Terms of use</h1>
<h2>1. The service</h2><p>On request from an AI assistant, this service creates, reads and changes drawings on AXDraw. It is free and needs no account.</p>
<h2>2. A link is a key</h2><p>Anyone with a drawing's link can open it, and anyone with a live link can also change it. Share it only with people who should see it, and use only links you are entitled to use.</p>
<h2>3. Check the result</h2><p>Drawings are an AI's reading of your request and may be wrong or incomplete. Check them before relying on them. Changes and deletions on a live canvas apply to everyone on it.</p>
<h2>4. Not allowed</h2><ul><li>Reading or changing other people's canvases without permission</li><li>Creating or spreading content that is illegal or infringes others' rights</li><li>Evading limits, flooding or disrupting the service</li></ul>
<h2>5. Your drawings</h2><p>They remain yours. We use them only as needed to provide the service: storing them encrypted and delivering them to people with the link.</p>
<h2>6. Availability and liability</h2><p>The service may change or stop. Save important drawings to a file from AXDraw. As far as the law allows, we are not liable for indirect damage from using this free service. This does not limit liability for intent, gross negligence, or where the law does not permit it.</p>
<h2>7. Governing law</h2><p>The laws of the Republic of Korea.</p>
<h2>8. Contact</h2><p>${mail(options)}</p></section>`,
};

const SUPPORT: Page = {
  title: "지원 · Support",
  body: (options) => `
<h1>지원</h1>
<p>문의: ${mail(options)}</p>
<p><strong>링크 전체를 보내지 마세요.</strong> 쉼표 뒤는 그림을 여는 키입니다. 문제를 찾는 데에는 쉼표 앞부분과 화면에 나온 오류 이름(예: WRONG_KEY)이면 충분합니다.</p>
<h2>자주 묻는 질문</h2>
<dl>
<dt>실시간 캔버스 링크는 어디에 있나요?</dt><dd><a href="${options.siteOrigin}">AXDraw</a>에서 실시간 협업을 시작한 뒤 링크를 복사하세요. #room= 으로 시작하는 부분이 끝까지 있어야 합니다.</dd>
<dt>공유 링크의 그림을 고쳐 달라고 했더니 새 링크가 나왔어요.</dt><dd>공유 링크(#share=)는 그 순간의 사본이라 바뀌지 않습니다. 고친 내용은 새 링크에 담깁니다.</dd>
<dt>만든 그림을 완전히 지우고 싶어요.</dt><dd>그림을 만들 때 AI가 함께 알려 준 삭제 링크를 열고 확인하세요. 링크가 없으면 위 주소로 쉼표 앞부분만 보내 주세요.</dd>
<dt>실수로 지웠어요.</dt><dd>같은 대화에서 “방금 지운 것을 되돌려줘”라고 말하면 됩니다.</dd>
<dt>RATE_LIMITED</dt><dd>1분쯤 뒤에 다시 해 주세요.</dd>
<dt>WRONG_KEY, INVALID_LINK</dt><dd>링크가 잘렸을 가능성이 큽니다. 다시 복사해 주세요.</dd>
<dt>LOCKED</dt><dd>캔버스에서 잠근 도형입니다. AXDraw에서 잠금을 풀거나 AI에게 잠금 해제를 부탁하세요.</dd>
</dl>
<section lang="en"><h1>Support</h1>
<p>Contact: ${mail(options)}</p>
<p><strong>Don't send the whole link.</strong> The part after the comma is the key to the drawing. The part before it and the error name (such as WRONG_KEY) are enough to look into a problem.</p>
<dl>
<dt>Where is the live link?</dt><dd>Start Live collaboration in <a href="${options.siteOrigin}">AXDraw</a> and copy the link, including everything from #room= on.</dd>
<dt>I asked to change a shared drawing and got a new link.</dt><dd>A share link (#share=) is a snapshot that never changes. The changed version has its own link.</dd>
<dt>How do I erase a drawing for good?</dt><dd>Open the delete link the assistant gave you with the drawing and confirm. Without it, send us the part of the drawing's link before the comma.</dd>
<dt>Something was deleted by mistake.</dt><dd>In the same conversation, say “bring back what you just deleted”.</dd>
<dt>RATE_LIMITED</dt><dd>Wait about a minute and try again.</dd>
<dt>WRONG_KEY, INVALID_LINK</dt><dd>The link was probably cut off. Copy it again.</dd>
<dt>LOCKED</dt><dd>The object is locked on the canvas. Unlock it in AXDraw or ask the assistant to unlock it.</dd>
</dl></section>`,
};

const PAGES: Record<string, Page> = { "/": HOME, "/privacy": PRIVACY, "/terms": TERMS, "/support": SUPPORT };

const STYLE = `:root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#faf7f2;color:#2b2926;font:17px/1.75 -apple-system,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;word-break:keep-all;overflow-wrap:anywhere}main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem 5rem}h1{font-size:1.9rem;line-height:1.35;margin:0 0 1rem}h2{font-size:1.15rem;margin:2.2rem 0 .5rem}a{color:#1a5fa8}table{width:100%;border-collapse:collapse;font-size:.93rem}th,td{text-align:left;vertical-align:top;padding:.6rem .7rem;border-bottom:1px solid #ddd5c8}th{border-bottom-width:2px}code{background:#efe9de;padding:.1em .35em;border-radius:4px}section[lang=en]{margin-top:4rem;padding-top:3rem;border-top:2px solid #ddd5c8}dt{font-weight:700;margin-top:1.1rem}dd{margin:.2rem 0 0}nav{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;margin-top:3rem}.draft{background:#ffe8a3;padding:.7rem 1.25rem;text-align:center;font-weight:600}@media(max-width:560px){table,tbody,tr,td{display:block}tr:first-child{display:none}td{border:0;padding:.15rem 0}td:first-child{font-weight:700;margin-top:1rem}}`;

export function page(pathname: string, options: PageOptions): Response | null {
  const found = PAGES[pathname];
  if (!found) return null;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${found.title} — AXDraw</title>${options.final ? "" : '<meta name="robots" content="noindex">'}<style>${STYLE}</style></head><body>${options.final ? "" : '<div class="draft">초안 · 아직 시행되지 않았습니다 (Draft, not in effect)</div>'}<main>${found.body(options)}</main></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=300",
    },
  });
}
