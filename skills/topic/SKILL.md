---
name: topic
description: nunchi 세션 주제를 보거나 바꿀 때 사용 - 사용자가 /nunchi:topic, '주제 바꿔', '주제를 X로' 등을 말할 때.
---

# nunchi topic — 세션 주제 보기·바꾸기

주제는 기억을 묶는 단위이고, 상위 주제와 참조 폴더를 가질 수 있다. 한 세션에 주제를 여러 개 적용할 수 있고, 적용한 주제의 상위 주제도 함께 활성이 된다. 이 스킬의 일은 **이 세션의 주제를 `nunchi_topic` 도구로 확인하거나 바꾸는 것**이다. 주제의 수정·삭제와 기본 주제 지정은 대시보드 WorkSpace 탭에서만 가능하다.

## 공통

- `session_id`는 SessionStart가 컨텍스트에 주입한 값(`[nunchi] 이 세션 id: ...`)을 쓴다. 직접 만들거나 추측하지 않는다.
- `set`·`clear`의 결과 텍스트(주제 블록)가 곧 새 주제 주입이다. 그대로 따르고 같은 내용을 되풀이해 설명하지 않는다.
- 기본 주제(목록에서 `default: true`)는 모든 세션에서 활성이고 `clear`로 빠지지 않는다. 빼려면 대시보드에서 기본 지정을 풀어야 한다고 안내한다.

## 절차

1. **인자가 없다** (`/nunchi:topic`) — `nunchi_topic(action: list)`로 주제 목록을 보여 주고, 현재 세션에 맞는 것을 사용자가 고르게 한다(여러 개 가능). 하나를 고르면 `nunchi_topic(action: set, name, session_id)`, 여럿이면 `names: [...]`로 실행한다.
2. **인자가 있다** (`/nunchi:topic 대시보드 UI`, "주제를 X로") — 바로 `nunchi_topic(action: set, name: X, session_id)`를 실행한다. 기본은 **교체**다 — 지금 적용된 주제를 두고 더하려는 요청("X도 같이")이면 `add: true`를 붙인다.
3. **주제를 빼거나 해제한다** — 한 주제만 빼려면 `nunchi_topic(action: clear, name: X, session_id)`, 전부 해제하려면 `name` 없이 `clear`.
4. **권장 질문을 켜고 끈다** ("주제 그만 물어봐", "다시 물어봐") — `nunchi_topic(action: set, session_id, recommend: false)`(끄기)·`recommend: true`(켜기). 주제 지정 없이 `recommend`만 주면 적용된 주제는 그대로다. `clear`에 `recommend`를 함께 주면 주제도 해제되므로 끄기·켜기에는 쓰지 않는다.
5. **이름에 맞는 주제가 없다** — `set`이 "주제 없음"으로 실패하면 `list`에서 비슷한 이름을 제시한다. 비슷한 것도 없거나 사용자가 원하면 **새로 만들지 먼저 묻는다.** 승낙해야만 `create`(이름·설명, 필요하면 상위 주제 `parent`·참조 폴더 `folders` — 이 둘을 주면 `session_id`도) 후 `set`한다. 사용자 요청 없이 주제를 만들지 않는다.

## 하지 말 것

- 주제 삭제·수정을 시도하지 않는다 (대시보드 전용 — 도구가 열려 있지 않다).
- 사용자가 요청하지 않았는데 주제를 바꾸지 않는다.
