import { useCallback, useEffect, useState } from 'react';

const THEME_STORAGE_KEY = 'schemabrief-theme';

export function useEditorialTheme() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      // Default to Warm Light Paper mode for first-time visitors
      return false;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('theme-transition');
    root.classList.toggle('dark', dark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
    const timer = window.setTimeout(() => {
      root.classList.remove('theme-transition');
    }, 240);
    return () => window.clearTimeout(timer);
  }, [dark]);

  const toggleTheme = useCallback(() => {
    setDark((prev) => !prev);
  }, []);

  return { dark, toggleTheme };
}
