/**
 * 이 패키지가 의도적으로 던지는 오류.
 * code:
 *   INVALID_INPUT 입력 형식·값이 잘못됨
 *   NOT_FOUND     없는 항목·이벤트·probe·분기를 가리킴
 *   CONFLICT      현재 상태와 맞지 않는 연산(이미 확정됨, 이미 대체됨, 분기 충돌 등)
 *   CONFIG        설정·환경(ALC_HOME, 스키마 버전) 문제
 */
export class AlcError extends Error {
  /**
   * @param {'INVALID_INPUT'|'NOT_FOUND'|'CONFLICT'|'CONFIG'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'AlcError';
    this.code = code;
  }
}
