import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SchemaBriefPage } from './pages/SchemaBriefPage.tsx';

// Lazy-load private /studio + Firebase Auth so public visitors never download studio bundle code
const StudioPage = lazy(() => import('./pages/StudioLazyBoundary.tsx'));

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public SEO-indexed SchemaBrief Routes (100% Free In-Browser, 0 Firestore, 0 Server LLM) */}
        <Route path="/" element={<SchemaBriefPage initialTab="welcome" />} />
        <Route path="/csv-dashboard" element={<SchemaBriefPage initialTab="visuals" />} />
        <Route path="/ddl-visualizer" element={<SchemaBriefPage initialTab="mix" />} />
        <Route path="/text-to-sql" element={<SchemaBriefPage initialTab="query" />} />

        {/* Graceful redirects for legacy SEO paths */}
        <Route path="/text-to-sql-prompt-builder" element={<Navigate to="/text-to-sql" replace />} />
        <Route path="/sql-validator" element={<Navigate to="/text-to-sql" replace />} />

        {/* Private Hidden Editorial Workbench (Strict Auth + noindex) */}
        <Route
          path="/studio"
          element={
            <Suspense
              fallback={
                <div className="min-h-screen bg-[var(--bg)] text-[var(--muted)] flex items-center justify-center font-mono text-[12px]">
                  Loading private workspace…
                </div>
              }
            >
              <StudioPage />
            </Suspense>
          }
        />
        <Route path="/admin" element={<Navigate to="/studio" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
