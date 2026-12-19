# ChatGPT Directory 제출 (#101)

ChatGPT Directory 는 플러그인 ZIP 을 업로드해 제출한다 ([제출 문서](https://developers.openai.com/plugins/deploy/submission)). 패키지 원본은 [`chatgpt-plugin/`](../chatgpt-plugin)이다.

> **이 레포는 public이다.** 리뷰어 테스트 계정 자격증명은 포털의 Review details 에만 입력한다. ZIP 에 넣으면 업로드가 거부된다.

## ZIP 만들기

```bash
mkdir -p build && rm -f build/todo-calendar-chatgpt-plugin.zip
(cd chatgpt-plugin && zip -qr ../build/todo-calendar-chatgpt-plugin.zip .)
```

`dist/` 는 npm 에 publish 되는 디렉터리라 ZIP 은 `build/` 에 만든다. `plugin.json` 의 `version` 은 `package.json` 과 맞춘다. 서버의 tool 변경은 OpenAI 가 매일 다시 스캔하므로 ZIP 을 다시 올릴 필요가 없다. 리스팅 문구·아이콘·테스트 케이스를 바꿀 때만 다시 올린다.

## 포털 절차

1. OpenAI 조직 설정에서 개인 개발자 인증을 마친다. 리스팅의 개발자 이름은 이 인증에서 정해진다.
2. Plugins → Upload new or existing plugin 에서 ZIP 을 올린다.
3. MCPs → Connect 에서 포털이 보여주는 도메인 검증 토큰을 Cloud Run 에 주입한다 ([deploy.md](deploy.md) 주의 항목). `https://mcp.todo-calendar.com/.well-known/openai-apps-challenge` 가 토큰을 돌려주면 연결과 OAuth 로그인을 마친다.
4. tool 스캔 결과의 Issues 를 확인한다.
5. Review details 에 데모 영상 URL 과 테스트 계정을 입력한다. 테스트 계정은 MFA·이메일 코드·매직 링크 없이 바로 로그인돼야 한다.
6. Submit for review. 승인 후 Publish plugin 은 작업자가 시점을 정해 누른다.
