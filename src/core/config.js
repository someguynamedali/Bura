// Все неуточнённые места правил собраны здесь отдельными параметрами.
// Значение по умолчанию — первое в options. Тексты для экрана правил лежат в i18n
// по ключам rule.<id> и rule.<id>.<value>.
//
// Чтобы добавить свой вариант: допишите значение в options, реализуйте его в модуле
// из поля module и добавьте строку в src/client/i18n/ru.js.

export const HAND_SIZE = 4;

export const RULE_PARAMS = [
  // Взятка
  { id: 'beatRule', group: 'trick', options: ['eachCard', 'oneSuit'], module: 'beat.js' },
  { id: 'closedCount', group: 'trick', options: ['same', 'upTo'], module: 'beat.js' },
  { id: 'obligation', group: 'trick', options: ['free', 'mustBeat', 'mustFollow'], module: 'beat.js' },
  { id: 'revealClosed', group: 'trick', options: ['gameEnd', 'trickEnd', 'never'], module: 'view.js' },
  // Козырь
  { id: 'trumpRule', group: 'trump', options: ['openNew', 'cycle', 'fixed'], module: 'trump.js' },
  { id: 'trumpEvery', group: 'trump', options: [3, 1, 2, 4, 5], module: 'trump.js' },
  // Первый ход
  { id: 'firstSource', group: 'first', options: ['separate', 'stock'], module: 'first-turn.js' },
  { id: 'colorChooser', group: 'first', options: ['host', 'random', 'auto'], module: 'first-turn.js' },
  { id: 'firstTie', group: 'first', options: ['redrawTied', 'redrawAll', 'clockwise'], module: 'first-turn.js' },
  { id: 'teamStarter', group: 'first', options: ['alternate', 'firstSeat', 'random'], module: 'first-turn.js' },
  { id: 'nextStarter', group: 'first', options: ['winner', 'redetermine'], module: 'match.js' },
  // Итог
  { id: 'resultRule', group: 'result', options: ['mostPoints'], module: 'scoring.js' },
];

export const defaultConfig = () =>
  Object.fromEntries(RULE_PARAMS.map((p) => [p.id, p.options[0]]));

/** Приводит чужие данные к корректным настройкам: неизвестное отбрасывается. */
export function normalizeConfig(raw) {
  const cfg = defaultConfig();
  if (raw && typeof raw === 'object') {
    for (const p of RULE_PARAMS) {
      const found = p.options.find((o) => String(o) === String(raw[p.id]));
      if (found !== undefined) cfg[p.id] = found;
    }
  }
  return cfg;
}
