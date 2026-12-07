<!-- liar-atlas-schema: v1.0 -->
# Project Plan: Sample Payment Integration

## 1. GOAL

### [G-01] 결제 승인 및 웹훅 서명 검증 구현
- **Success Metric**: 결제 승인·웹훅 단위 테스트 100% 통과
- **Priority**: `critical`

## 2. ROADMAP

### [P-01] Phase 1: 핵심 결제 API 연동 (`v0.1.0`)
- **Linked Goals**: `G-01`
- **Target Tasks**: `T-001`, `T-002`

## 3. WORKFLOW

### [W-01] Stage 1: 요청 검증 -> 외부 승인 -> DB 반영
- **Order**: `1`

## 4. TASK

### - [x] [T-001] 결제 승인 API 핸들러 구현
- **@goal**: `G-01`
- **@phase**: `P-01`
- **@stage**: `W-01`
- **@artifacts**:
  - `src/payments/confirm.ts`
- **@symbols**:
  - `src/payments/confirm.ts#confirmPayment`
- **@tests**:
  - `tests/payments/confirm.test.ts`
- **@env**: `TOSS_SECRET_KEY`
- **Acceptance Criteria**:
  - `[AC-001-1]` **file_exists**: `src/payments/confirm.ts` 파일이 생성되어야 함
  - `[AC-001-2]` **ast_symbol**: `src/payments/confirm.ts#confirmPayment` 함수가 구현되어야 함
  - `[AC-001-3]` **test_pass**: `tests/payments/confirm.test.ts` 테스트가 skip 없이 통과해야 함
  - `[AC-001-4]` **semantic_rule**: DB 주문 금액과 요청 금액이 다르면 외부 API 호출 전에 400 에러를 반환해야 함
