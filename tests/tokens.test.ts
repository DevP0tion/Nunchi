// bun test tests/tokens.test.ts
// 자동 주입용 검색 단어·검색 생략 판정 (memory/tokens.ts).
import { expect, test } from "bun:test";
import { promptTokens, skipsSearch, stem } from "../memory/tokens.ts";

test("promptTokens: 경로·URL·기능어·짧은 영문을 빼고 등장 순 8개", () => {
  expect(promptTokens("the dev 서버를 C:\\Users\\me\\proj 에서 다시 띄우고 https://example.com/a 확인해줘 UI도"))
    .toEqual(["서버를", "띄우고", "확인해줘", "UI도"]);
  // 4글자 이상 영문은 남긴다. 숫자·3글자 이하 영문은 뺀다
  expect(promptTokens("nunchi 0.14 릴리스 npm run build")).toEqual(["nunchi", "릴리스", "build"]);
  expect(promptTokens("가나 다라 마바 사아 자차 카타 파하 거너 더러 머버")).toHaveLength(8);
  expect(stem("서버를")).toBe("서버");
});

test("skipsSearch: 문구 다듬기와 짧은 승인만 생략", () => {
  for (const p of ["표현이 어색한 문장을 다듬어줘", "네", "승인, 진행", "질문 도구 호출", "ok"])
    expect([p, skipsSearch(p)]).toEqual([p, true]);
  for (const p of ["릴리스 진행", "main에 병합해", "dev -> main 병합해", "0.14 → 0.15 릴리스 진행", "모두 푸시", "대시보드 UI를 새로 디자인해줘"])
    expect([p, skipsSearch(p)]).toEqual([p, false]);
  // 긴 작업 지시 안의 "문장 … 제거"는 문구 다듬기가 아니다
  expect(skipsSearch("서버 로그의 오류 문장 수집기를 고치고 " + "테스트를 추가한 뒤 ".repeat(20) + "중복 제거")).toBe(false);
});
