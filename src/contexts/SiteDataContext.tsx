import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { SEED_SITE_CONTENT } from '../data/seedData.ts';
import {
  fetchPublishedPosts,
  fetchPublishedProjects,
  fetchSiteContent,
} from '../services/firestoreService.ts';
import {
  fetchEngagementSummary,
  type EngagementCounts,
} from '../services/socialService.ts';
import type { Post, Project, SiteContent } from '../types.ts';
import { useFirebase } from './FirebaseContext.tsx';

interface SiteDataContextValue {
  siteContent: SiteContent;
  posts: Post[];
  projects: Project[];
  loadingSite: boolean;
  loadingPosts: boolean;
  loadingProjects: boolean;
  getLikesCount: (itemType: 'post' | 'project', itemId: string, altId?: string) => number;
  getCommentsCount: (itemType: 'post' | 'project', itemId: string, altId?: string) => number;
  isLikedByMe: (itemType: 'post' | 'project', itemId: string, altId?: string) => boolean;
}

const SiteDataContext = createContext<SiteDataContextValue | undefined>(undefined);

export function SiteDataProvider({ children }: { children: ReactNode }) {
  const { user, authReady } = useFirebase();
  const [siteContent, setSiteContent] = useState<SiteContent>(SEED_SITE_CONTENT);
  const [posts, setPosts] = useState<Post[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingSite, setLoadingSite] = useState(true);
  const [loadingPosts, setLoadingPosts] = useState(true);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [engagement, setEngagement] = useState<EngagementCounts>({
    likes: {},
    comments: {},
    likedByMe: {},
  });

  useEffect(() => {
    let cancelled = false;
    void fetchSiteContent()
      .then((next) => {
        if (!cancelled) setSiteContent(next);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingSite(false);
      });

    void fetchPublishedPosts()
      .then((next) => {
        if (!cancelled) setPosts(next);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingPosts(false);
      });

    void fetchPublishedProjects()
      .then((next) => {
        if (!cancelled) setProjects(next);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingProjects(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    void fetchEngagementSummary(user?.uid)
      .then((next) => {
        if (!cancelled) setEngagement(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid]);

  const getLikesCount = useCallback(
    (itemType: 'post' | 'project', itemId: string, altId?: string) => {
      const byId = engagement.likes[`${itemType}_${itemId}`] || 0;
      if (byId > 0) return byId;
      if (altId) {
        return engagement.likes[`${itemType}_${altId}`] || 0;
      }
      return 0;
    },
    [engagement.likes],
  );

  const getCommentsCount = useCallback(
    (itemType: 'post' | 'project', itemId: string, altId?: string) => {
      const byId = engagement.comments[`${itemType}_${itemId}`] || 0;
      if (byId > 0) return byId;
      if (altId) {
        return engagement.comments[`${itemType}_${altId}`] || 0;
      }
      return 0;
    },
    [engagement.comments],
  );

  const isLikedByMe = useCallback(
    (itemType: 'post' | 'project', itemId: string, altId?: string) => {
      const byId = Boolean(engagement.likedByMe[`${itemType}_${itemId}`]);
      if (byId) return true;
      if (altId) {
        return Boolean(engagement.likedByMe[`${itemType}_${altId}`]);
      }
      return false;
    },
    [engagement.likedByMe],
  );

  return (
    <SiteDataContext.Provider
      value={{
        siteContent,
        posts,
        projects,
        loadingSite,
        loadingPosts,
        loadingProjects,
        getLikesCount,
        getCommentsCount,
        isLikedByMe,
      }}
    >
      {children}
    </SiteDataContext.Provider>
  );
}

export function useSiteData() {
  const ctx = useContext(SiteDataContext);
  if (!ctx) {
    throw new Error('useSiteData must be used within SiteDataProvider');
  }
  return ctx;
}
