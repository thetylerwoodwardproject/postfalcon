import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Testing Library only unmounts between tests by itself when vitest's globals are on.
afterEach(cleanup);
