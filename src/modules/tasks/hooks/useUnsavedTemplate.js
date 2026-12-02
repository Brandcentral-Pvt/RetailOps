import { useContext, useLayoutEffect } from 'react';
import { TemplateNavigationGuardContext } from './templateNavigationGuard';

export default function useUnsavedTemplate(blocked, uncertain = false) {
  const { register, allowNavigation } = useContext(TemplateNavigationGuardContext);
  // Publish and clear the guard with the form commit, before another browser
  // event can observe the newly rendered form with stale protection state.
  useLayoutEffect(() => {
    if (!blocked) return undefined;
    const message = uncertain
      ? 'A save has an unconfirmed outcome. Leave this page and lose the exact retry command?'
      : 'You have unsaved template changes. Leave without saving?';
    return register({ message, index: window.history.state?.idx,
      location: window.location.pathname + window.location.search + window.location.hash });
  }, [blocked, uncertain, register]);
  return allowNavigation;
}
