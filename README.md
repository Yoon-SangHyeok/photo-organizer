# 사진 정리 도구 (photo-organizer)

> **English summary** — A local, non-destructive Windows GUI tool for cleaning up photo libraries.
> It finds exact duplicates (SHA-1) and near-duplicates (dHash), restores missing capture dates from
> Google Takeout JSON sidecars and filename patterns (`IMG_20231201_123456`, `KakaoTalk_…`,
> `Screenshot_…`, Unix timestamps), fixes mismatches between filename dates and EXIF dates, and can
> sort files into `year/month` folders or rename them by a date pattern. Nothing is ever deleted:
> duplicates are moved, originals are backed up before metadata writes, and every operation can be
> undone from a log. All processing stays on your machine.
> Run: install Node.js 22+, then double-click `start.cmd`. License: MIT.

중복 사진을 정리하고, 촬영 날짜가 없는 사진·동영상에 날짜를 채워 넣는 Windows용 GUI 도구예요.
**아무것도 지우지 않아요.** 중복은 작업 폴더로 옮기고, 날짜를 바꾸는 파일은 원본을 백업하며, 모든 작업은 되돌릴 수 있어요.

## 실행

1. [Node.js](https://nodejs.org) 22 이상이 필요해요.
2. `start.cmd`를 더블클릭하면 브라우저에 화면이 열려요. 처음 한 번은 필요한 파일을 자동으로 설치해요.
3. 검은 창을 닫으면 프로그램이 종료돼요.

## 기능

화면 맨 위에서 할 일을 고르면 그 작업만 해요: 중복 사진 정리 / 날짜 넣고 이름 바꾸기 / 날짜 불일치 고치기 / 전부 한 번에.


| 기능 | 설명 |
|---|---|
| 같은 파일 찾기 | 크기가 같은 파일끼리 내용(SHA-1)을 비교해요 |
| 비슷한 사진 찾기 | 압축되거나 크기가 바뀐 사본을 모양(dHash)으로 찾아요. 오판할 수 있어 기본으로는 적용하지 않아요 |
| 남길 사진 규칙 | 메타데이터 있음 → 해상도 → 폴더 우선순위 → 오래된 것 → 파일 크기, 순서와 사용 여부를 고를 수 있어요 |
| 날짜 채우기 | 구글 포토 JSON → 파일명(`IMG_20231201_123456`, `KakaoTalk_…`, `Screenshot_…`, `20231201`, 유닉스 시간 10/13자리) → (선택) 파일 생성·수정 시각 중 더 과거인 것 |
| 날짜 불일치 고치기 | 파일명 날짜와 촬영 날짜가 다른 날인 파일을 찾아, 파일명을 촬영 날짜로(원래 이름 형식 유지) 또는 촬영 날짜를 파일명 날짜로 고쳐요 |
| 날짜별 정리 | 적용할 때 `연도/월` 폴더로 옮겨요 |
| 이름 바꾸기 | 적용할 때 `{yyyy}{mm}{dd}_{HH}{MM}{ss}_{rest}` 같은 규칙으로 이름을 바꿔요. `{rest}`는 원래 이름에서 날짜를 뺀 부분이라 날짜가 두 번 들어가지 않아요 (`IMG_20231201_123456` → `20231201_123456_IMG`) |
| 미리보기 · 되돌리기 | 검사는 아무것도 바꾸지 않아요. 적용한 작업은 기록에서 한 번에 되돌려요 |

## 작업 폴더 구조

```
작업 폴더/
  중복/<시각>/…   옮겨진 중복 사진 (원래 폴더 구조 유지)
  백업/<시각>/…   날짜를 쓰기 전 원본
  logs/<시각>.jsonl  되돌리기용 기록
```

작업 폴더와 날짜별 정리 폴더는 검사 대상에서 자동으로 빠져요.

## 알아 둘 점

- 지원 형식: JPG, JPEG, PNG, HEIC, WEBP, GIF, BMP, TIFF, MP4, MOV, M4V, 3GP, AVI, MKV, WMV
- 날짜를 쓸 수 없는 형식: GIF, BMP, AVI, MKV, WMV (목록에는 보이지만 선택할 수 없어요)
- 비슷한 사진 찾기는 사진 수의 제곱만큼 비교해서, 수만 장이면 몇 분 걸릴 수 있어요
- 파일명의 날짜는 이 PC의 시간대로, 유닉스 시간은 이 PC 시간대로 바꿔서 넣어요

## 개발

```
npm test
```

## 라이선스

[MIT](LICENSE)
