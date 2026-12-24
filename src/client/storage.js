// Сохранение на устройстве. В закрытых режимах браузера хранилище может быть недоступно.
const PREFIX = 'bura.';

function wrap(name) {
  const area = () => window[name];
  return {
    get(key) {
      try {
        return JSON.parse(area().getItem(PREFIX + key));
      } catch (e) {
        return null;
      }
    },
    set(key, value) {
      try {
        if (value === null) area().removeItem(PREFIX + key);
        else area().setItem(PREFIX + key, JSON.stringify(value));
      } catch (e) {
        /* игра продолжится без сохранения */
      }
    },
  };
}

export const local = wrap('localStorage');
export const session = wrap('sessionStorage');
