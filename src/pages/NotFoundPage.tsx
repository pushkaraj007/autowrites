import { Link } from 'react-router-dom';
import { FadeUp } from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';

export function NotFoundPage() {
  return (
    <Layout>
      <FadeUp>
        <h1 className="font-serif text-[32px] font-medium tracking-[-0.02em] text-[var(--fg)]">
          404
        </h1>
        <p className="mt-3 font-sans text-[16px] text-[var(--muted)]">
          There&apos;s nothing at this address.
        </p>
        <p className="mt-5">
          <Link
            to="/"
            className="font-sans text-[15px] text-[var(--accent)] underline underline-offset-4"
          >
            ← Back home
          </Link>
        </p>
      </FadeUp>
    </Layout>
  );
}
