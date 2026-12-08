// Browsers can emit both events when the operator returns to a tab.
// Recheck once per return, even when the visibility and focus events are delivered separately.
export function revalidateWhenVisible(callback, page = document, target = window) {
  let armed = true;
  function arm() {
    armed = true;
  }
  function recheck() {
    if (!armed || page.visibilityState !== 'visible') return;
    armed = false;
    callback();
  }
  function visibilityChanged() {
    if (page.visibilityState === 'visible') recheck();
    else arm();
  }
  target.addEventListener('blur', arm);
  target.addEventListener('focus', recheck);
  page.addEventListener('visibilitychange', visibilityChanged);
  return () => {
    target.removeEventListener('blur', arm);
    target.removeEventListener('focus', recheck);
    page.removeEventListener('visibilitychange', visibilityChanged);
  };
}
