import { FirebaseProvider } from '../contexts/FirebaseContext.tsx';
import { StudioPage } from './StudioPage.tsx';

export default function StudioLazyBoundary() {
  return (
    <FirebaseProvider>
      <StudioPage />
    </FirebaseProvider>
  );
}
