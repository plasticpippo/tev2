module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*(*.)+(spec|test).+(ts|tsx|js)'],
  setupFilesAfterEnv: ['<rootDir>/src/__tests__/setup.ts'],
  transform: {
    '^.+\\.[jt]sx?$': ['ts-jest', {
      tsconfig: '<rootDir>/tsconfig.test.json'
    }]
  },
  // Mock isomorphic-dompurify for tests (ES module compatibility)
  moduleNameMapper: {
    '^isomorphic-dompurify$': '<rootDir>/src/__tests__/__mocks__/isomorphic-dompurify.ts',
  },
  // Allow ES modules from isomorphic-dompurify and its dependencies.
  // puppeteer 25 is ESM-only and the workspace hoists it to the repo-root
  // node_modules (../node_modules from backend/), so the ignore pattern must
  // also exempt the hoisted copies (a file is transformed only when it matches
  // NONE of these patterns, so every pattern must exempt puppeteer).
  transformIgnorePatterns: [
    'node_modules/(?!(isomorphic-dompurify|html-encoding-sniffer|@exodus|jsdom|whatwg-url|web-streams-polyfill|abort-controller|sax|xmlchars|data-urls|formdata-node|node-domexception|rrweb-cssom|cssstyle|parse5|puppeteer|puppeteer-core|@puppeteer)/)'
  ],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/__tests__/**',
    '!src/types/**',
    '!src/index.ts'
  ],
  coverageThreshold: {
    global: {
      branches: 15,
      functions: 15,
      lines: 15,
      statements: 15
    }
  }
};