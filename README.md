# 마크다움 (Markdown Actually) — Notion처럼 편집하는 Mac·Windows용 Markdown 앱

내 컴퓨터의 `.md` 파일을 Notion 페이지처럼 블록 단위로 편집하는 macOS·Windows 앱입니다.
이름 "마크다움"은 "마크다운답게"라는 뜻입니다. 영문 이름은 **Markdown Actually**입니다.
메뉴, 단축키, 간격, 색은 Notion 화면을 직접 측정한 값에 맞췄습니다.
앱에서 복사한 블록을 Notion에 붙여 넣으면 콜아웃·토글·색이 그대로 유지됩니다.

> 이 앱은 Notion Labs, Inc.와 관계가 없는 비공식 앱입니다. Notion은 Notion Labs, Inc.의 상표입니다.

## 내려받기와 설치 (Mac)

1. [Releases](../../releases)에서 제목에 **(Mac용)**이 붙은 릴리스의 `MarkdownActually-…-macOS-universal.zip`(0.1.0은 `Markdown-…`)을 내려받습니다.
2. zip 파일을 두 번 눌러 압축을 풉니다.
3. `마크다움.app`을 `응용 프로그램` 폴더로 옮깁니다.

필요한 환경은 macOS 12 이상입니다. Apple Silicon(M 칩)과 Intel Mac에서 모두 실행됩니다.

### 처음 열 때 (경고가 뜨는 경우)

이 앱은 Apple 개발자 서명과 공증을 받지 않았습니다. 그래서 처음 열면 macOS가 앱을 막습니다. 아래 순서로 한 번만 허용하면 됩니다.

**macOS 15 이상**

1. `마크다움.app`을 한 번 엽니다. 차단 안내가 뜨면 닫습니다.
2. Apple 메뉴 → 시스템 설정 → 개인정보 보호 및 보안을 엽니다.
3. 아래쪽 보안 항목에서 **그래도 열기**를 누릅니다. 이 버튼은 열기를 시도한 뒤 약 1시간 동안 보입니다.
4. 로그인 암호를 입력합니다.
5. 다시 뜨는 경고에서 **열기**를 누릅니다.

**macOS 14 이하**

1. Finder에서 `마크다움.app`을 Control-클릭합니다.
2. **열기**를 고릅니다.
3. 안내 창에서 **열기**를 누릅니다.

한 번 허용하면 다음부터는 두 번 눌러 열 수 있습니다. 회사가 관리하는 Mac은 이 설정이 잠겨 있을 수 있습니다. 자세한 내용은 Apple 안내 [Safely open apps on your Mac](https://support.apple.com/en-us/102445)를 보세요.

### `.md` 파일을 이 앱으로 열기

1. Finder에서 `.md` 파일 하나를 고릅니다.
2. 파일 → 정보 가져오기를 엽니다.
3. "다음으로 열기"에서 `마크다움`을 고릅니다.
4. **모두 변경**을 누릅니다.

## 내려받기와 설치 (Windows)

1. [Releases](../../releases)에서 제목에 **(Windows용)**이 붙은 릴리스를 엽니다.
2. PC에 맞는 설치 파일을 내려받습니다.
   - 대부분의 PC(Intel·AMD): `MarkdownActually-…-Windows-x64-setup.exe`(0.1.0은 `Markdown-…`)
   - ARM PC(Snapdragon 등): `MarkdownActually-…-Windows-arm64-setup.exe`(0.1.0은 `Markdown-…`)
3. 설치 파일을 실행합니다. 관리자 권한 없이 지금 사용자에게 설치됩니다.
4. 시작 메뉴에서 **마크다움**을 엽니다.

PC 종류는 설정 → 시스템 → 정보의 "시스템 종류"에서 봅니다. "x64 기반 프로세서"면 x64, "ARM 기반 프로세서"면 arm64입니다.

Windows 11(ARM64)에서 확인했습니다. x64 설치 파일은 ARM64 Windows의 x64 에뮬레이션에서 확인했습니다.

### 설치할 때 경고가 뜨는 경우

이 설치 파일은 코드 서명을 받지 않았습니다. 그래서 "Windows의 PC 보호" 창이 뜰 수 있습니다.

1. 창에서 **추가 정보**를 누릅니다.
2. **실행**을 누릅니다.

### `.md` 파일을 이 앱으로 열기 (Windows)

설치하면 `.md`·`.markdown` 파일이 이 앱에 연결됩니다. 다른 앱이 이미 기본 앱이면 아래처럼 바꿉니다.

1. 파일 탐색기에서 `.md` 파일을 오른쪽 클릭합니다.
2. **연결 프로그램** → **다른 앱 선택**을 고릅니다.
3. `마크다움`을 고르고 **항상**을 누릅니다.

### Mac판과 다른 점

- 단축키는 ⌘ 대신 Ctrl을 씁니다. 예: 저장 Ctrl+S, 찾기 Ctrl+F, 창 닫기 Ctrl+W, 종료 Ctrl+Q.
- 창에 메뉴 막대가 없습니다. 메뉴 기능은 같은 단축키로 씁니다.
- 새로고침(F5)과 인쇄(Ctrl+P)는 꺼져 있습니다. 브라우저 기능이라 편집 중인 내용이 사라질 수 있기 때문입니다.
- Notion으로 복사할 때 클립보드에 쓰는 형식이 Chrome과 같은 것을 확인했습니다. Windows용 Notion 앱에 직접 붙여 넣는 것은 아직 확인하지 않았습니다.

## 0.2.0에서 바뀐 점

- 이름을 **마크다움(Markdown Actually)**으로 바꿨습니다. 0.1.0을 쓰던 Mac은 새 앱을 설치하면 파일 연결과 설정이 그대로 이어집니다(앱 ID는 같습니다).
- **메타데이터 표**: 파일 맨 위 프런트매터(YAML)를 접고 펴는 "메타데이터" 표로 보여 줍니다. 목록 값은 칩으로, 자주 찾는 칸(title·type·status·summary·tags·created·updated 등)을 위로 올립니다. 파일 속 순서와 내용은 바꾸지 않습니다.
- **목차 들여쓰기**: 문서에 있는 가장 높은 제목 단계를 맨 왼쪽에 둡니다. 제목 1 없이 제목 2부터 쓰는 문서에서도 목차가 "목차" 글자와 맞습니다(Notion과 같음).
- **표 너비**: 열 너비를 정하지 않은 일반 Markdown 표는 본문 너비를 채웁니다. 칸 최대 너비 제한을 풀어 글이 덜 접힙니다. 열 너비가 있는 표는 그대로입니다.
- 프런트매터로 시작하는 문서를 열 때 첫 블록이 선택된 채로 열리던 문제를 고쳤습니다.

## 할 수 있는 것

- **블록**: 문단, 제목 1~4, 토글 제목, 글머리·번호·할 일 목록, 토글, 인용, 콜아웃, 코드, 블록 수식, 구분선, 표, 이미지, 목차, 다단
- **입력과 키**: Markdown 단축 입력(`# `, `- `, `> ` 등), Enter·Backspace·Tab 규칙, Notion 단축키, 한글 입력기 조합 입력
- **메뉴**
  - `/` 메뉴(날짜·이모지·수식 포함), `+` 버튼
  - ⋮⋮ 블록 메뉴(전환·색·목록 형식)
  - 글자 선택 도구, 링크·색·수식 창
  - 이모지 선택기, `:` 메뉴, `@` 날짜 메뉴, 날짜 편집 창
- **이동·선택**: 끌어서 옮기기, 블록 선택, 복제, 삭제
- **표**: 행·열 추가(아래·오른쪽 + 막대), 삽입·복제·삭제·옮기기, 제목 행·열, 행·열 색, 열 너비 끌기, 너비에 맞추기, 칸 범위 선택
- **멘션**: 날짜 멘션("@오늘", "@어제" 같은 상대 표시, 자정에 다시 그림), 페이지 멘션 표시
- **저장**: Notion Markdown 형식으로 저장합니다. 고치지 않은 파일은 원래 바이트 그대로 둡니다.
- **복사·붙여넣기**: 블록 단위와 줄 일부 모두 Notion과 같은 규칙으로 복사합니다. 위쪽 막대의 "페이지 전체 복사"로 문서 전체를 한 번에 복사합니다. 제목 2·3·4의 기본 배경색(노랑·파랑·회색)도 함께 넘어갑니다. Notion 웹과 데스크톱 앱에 그대로 붙습니다. Mac에서는 Aside 브라우저로 연 Notion에도 붙습니다.
- **모양**: Notion의 밝은·어두운 화면 색, 블록 간격, 글꼴

## 알아 둘 점

- **Notion 서버가 필요한 기능은 없습니다.** 사람·페이지 검색으로 멘션 넣기, 리마인더, 데이터베이스, AI, 댓글, 공유, 페이지 만들기, 동기화 블록이 여기에 해당합니다. 파일에 이미 있는 멘션은 보여 주고, 저장할 때 그대로 남기고, 복사도 합니다.
- **파일에 남지 않는 속성이 있습니다.** 글머리 형식, 인용 크기, 토글 열림 상태, 이미지 너비입니다. Notion의 Markdown 형식에도 이 칸이 없습니다. Notion으로 복사할 때는 함께 전달됩니다.
- **Notion 붙여넣기는 공개되지 않은 형식을 씁니다.** Notion이 형식을 바꾸면 콜아웃·색이 유지되지 않을 수 있습니다. 그래도 일반 Markdown을 항상 함께 넣으므로 글은 붙습니다.
- **굵게·기울임 표기**: 문서를 고쳐 저장하면 `<b>`, `<i>` 표기로 바뀝니다. Notion이 Markdown을 내보낼 때와 같은 표기입니다.

## 소스에서 직접 빌드하기

Mac에서 필요한 것은 아래와 같습니다.

- macOS 12 이상, Xcode Command Line Tools
- Node.js 22
- Rust 1.88 이상([rustup](https://rustup.rs))

```bash
npm ci
npm test                 # 화면·편집기 테스트
npm run test:native      # Rust 클립보드 테스트
npm run app:build        # 지금 Mac의 칩용 앱
```

결과는 `src-tauri/target/release/bundle/macos/마크다움.app`에 생깁니다.

Apple Silicon과 Intel에서 모두 도는 앱은 아래처럼 만듭니다.

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npx tauri build --bundles app --target universal-apple-darwin
```

결과는 `src-tauri/target/universal-apple-darwin/release/bundle/macos/마크다움.app`에 생깁니다.

### Windows에서 빌드하기

필요한 것은 아래와 같습니다. Windows 11에서 빌드와 Rust 테스트를 확인했습니다.

- Visual Studio 2022 Build Tools("C++를 사용한 데스크톱 개발")
- Node.js 22
- Rust 1.88 이상([rustup](https://rustup.rs))

```powershell
npm ci
npm test
npm run test:native
npx tauri build
```

결과는 `src-tauri\target\release\bundle\nsis\`에 설치 파일(`마크다움_…-setup.exe`)로 생깁니다.

## 라이선스

[MIT](LICENSE). `vendor/tao/`는 오픈소스 `tao` 0.35.3을 고친 사본이며 원래 라이선스(Apache-2.0)를 따릅니다. 고친 내용은 `vendor/tao/README.PATCH.md`에 있습니다.
