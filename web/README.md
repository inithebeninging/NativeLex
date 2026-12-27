# NativeLex 일반 무료 호스팅용

ChatGPT 로그인이나 AI API 없이 동작하는 정적 PWA이다. 로그인 요구는 기존 호스팅의 접근 설정에서 발생했으며 이 코드에는 로그인 기능이 없다. 학습 기록은 기기 브라우저의 IndexedDB에 저장한다. Google Fonts 외부 요청도 이 배포 팩에서 제거하고 시스템 글꼴을 사용한다.

## Vercel

개인 비상업적 사용에는 Hobby 무료 플랜을 사용할 수 있다. 무료 사용량 제한이 적용된다. Vercel 관리 계정은 배포할 때 필요하며 방문자 계정은 앱 코드에서 요구하지 않는다.

이 폴더를 개인 Git 저장소에 업로드하고 Vercel에서 Import한다. Framework는 Other, Output Directory는 dist이며 Build Command는 필요 없다. vercel.json에 이 설정을 넣었다. Production 배포 주소를 사용한다. 배포 보호 설정을 켜면 호스팅 서비스의 로그인이 나타날 수 있으므로 방문자 로그인 없이 쓸 목적에 맞게 해당 설정을 확인한다.

## Cloudflare Pages

Cloudflare 관리 계정에서 Pages의 Direct Upload 기능으로 dist 폴더 내용 또는 dist 내용만 들어 있는 별도 ZIP을 업로드한다. 이 팩의 cloudflare-upload.zip을 사용할 수 있다. 정적 파일 요청은 현재 무료 플랜에서 무료이며, 파일 크기와 배포 횟수 등 플랫폼 제한은 적용된다. Functions/서버 DB/AI API는 사용하지 않는다.

## iPhone

배포한 HTTPS 주소를 Safari에서 열고 공유 메뉴의 홈 화면에 추가를 선택한다. 처음 온라인으로 연 뒤 앱과 샘플을 캐시한다. 실기기 설치와 비행기 모드 동작은 별도 확인이 필요하다.

호스팅 주소를 바꾸면 브라우저 저장 공간도 달라진다. 기존 주소에서 기록이 있다면 백업을 내보낸 뒤 새 주소에서 복원한다. 자동 계정 동기화는 구현하지 않았다.

## 포함 기능

50개 단어와 67개 의미, 검색, 카드 학습, 의미별 간격 복습, 개인 수집함, 수집한 미사용 어휘의 상황 연습, JSON 백업/복원. 상황 연습은 저장된 예시와 자기평가를 사용한다. 유료 AI API 키와 서버 환경변수는 필요하지 않다.

이 배포 팩은 일반 호스팅에 업로드할 준비를 한 것이며 아직 Vercel/Cloudflare 계정에 배포한 상태는 아니다. 실제 배포에는 소유자의 해당 서비스 계정이 필요하다.

## 내 컴퓨터에서 바로 배포

Node.js가 설치된 컴퓨터에서 ZIP을 풀고, vercel.json이 있는 NativeLex_FreeHosting 폴더에서 터미널을 연다.

```sh
npx vercel login
npx vercel --prod --scope inithebeninging1
```

로그인 화면에서 본인 계정으로 승인한다. 배포 질문에는 다음과 같이 답한다.

- Set up and deploy: Y
- Scope: inithebeninging
- Link to existing project: N
- Project name: nativelex
- Directory: ./
- Framework: Other (질문이 나오면 선택)
- Output directory: dist (설정 파일에서 자동 적용)

완료 후 터미널에 표시되는 Production 주소를 연다. 기존 duelog 또는 object-court 프로젝트를 선택하지 않는다. 이 패키지에는 빌드 과정, API 키, 환경변수가 필요하지 않다.

현재 상태: 웹에서 CLI 기기 승인은 완료됐으나, 개발 환경에서 api.vercel.com 네트워크 접근이 차단되어 CLI 인증 및 배포를 완료하지 못했다. 위 명령은 사용자의 컴퓨터에서 실행하는 대안이다.
