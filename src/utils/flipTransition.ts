import type { MouseEvent } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import type { Post, Project } from '../types.ts';

export interface TransitionNavigationState {
  previewPost?: Post;
  previewProject?: Project;
}

export function navigateWithOrigin(
  e: MouseEvent<HTMLAnchorElement>,
  navigate: NavigateFunction,
  to: string,
  extraState: TransitionNavigationState,
) {
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.shiftKey ||
    e.altKey ||
    e.button !== 0
  ) {
    return;
  }

  e.preventDefault();
  navigate(to, { state: extraState });
}
