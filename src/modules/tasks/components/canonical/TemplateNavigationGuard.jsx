import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { TemplateNavigationGuardContext } from '../../hooks/templateNavigationGuard';

// BrowserRouter does not expose the data-router blocker. Provide a new navigator
// to its descendants instead of mutating the router's shared history object.
export default function TemplateNavigationGuard({ children }) {
  const navigation = useContext(UNSAFE_NavigationContext);
  const guard = useRef(null), bypass = useRef(false);
  const register = useCallback(value => {
    guard.current = value;
    return () => { if (guard.current === value) guard.current = null; };
  }, []);
  const allowNavigation = useCallback(action => {
    bypass.current = true;
    try { return action(); } finally { bypass.current = false; }
  }, []);
  const allow = useCallback(() => bypass.current || !guard.current || window.confirm(guard.current.message), []);
  const navigator = useMemo(() => ({
    ...navigation.navigator,
    get action() { return navigation.navigator.action; },
    get location() { return navigation.navigator.location; },
    push: (...args) => { if (allow()) return navigation.navigator.push(...args); },
    replace: (...args) => { if (allow()) return navigation.navigator.replace(...args); },
  }), [navigation.navigator, allow]);
  const context = useMemo(() => ({ ...navigation, navigator }), [navigation, navigator]);
  const registration = useMemo(() => ({ register, allowNavigation }), [register, allowNavigation]);
  // The child's layout effect runs before BrowserRouter installs its history
  // listener in the parent layout effect. A passive effect is too late: the
  // router can handle a POP and unmount the dirty form before this guard runs.
  useLayoutEffect(() => {
    let restoring = false;
    const onPop = event => {
      if (restoring) { restoring = false; event.stopImmediatePropagation(); return; }
      const active = guard.current;
      if (!active || allow()) return;
      event.stopImmediatePropagation();
      const nextIndex = window.history.state?.idx;
      if (Number.isInteger(active.index) && Number.isInteger(nextIndex) && active.index !== nextIndex) {
        restoring = true;
        window.history.go(active.index - nextIndex);
      } else window.history.replaceState(window.history.state, '', active.location);
    };
    const onUnload = event => {
      if (guard.current && !bypass.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('popstate', onPop, true);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('popstate', onPop, true);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [allow]);
  return <TemplateNavigationGuardContext.Provider value={registration}>
    <UNSAFE_NavigationContext.Provider value={context}>{children}</UNSAFE_NavigationContext.Provider>
  </TemplateNavigationGuardContext.Provider>;
}
