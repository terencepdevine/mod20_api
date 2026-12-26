/**
 * API tests: Jest with ts-jest, against an in-memory MongoDB replica set
 * (list saves use transactions). Jest, not Vitest: the code loads its own
 * TypeScript modules with CommonJS require(), which Vitest leaves to Node
 * (and Node can't load .ts files); Jest compiles every required module.
 */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  transform: {
    // Type errors are checked by `npm run typecheck`, so tests compile fast
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tests/tsconfig.jest.json' }],
    // ES-module-only packages (below). Jest loads them as ES modules where
    // it can require() them (Node 24.9+), and as CommonJS before that, so
    // useESM compiles each to whichever Jest asks for.
    '^.+\\.js$': ['ts-jest', { useESM: true, tsconfig: { allowJs: true, isolatedModules: true } }]
  },
  // sanitize-html's HTML parser and its parts ship only as ES modules
  transformIgnorePatterns: ['/node_modules/(?!(htmlparser2|domhandler|domutils|dom-serializer|domelementtype|entities)/)'],
  moduleNameMapper: {
    '^@mod20/types(.*)$': '<rootDir>/../mod20_types$1'
  },
  globalSetup: '<rootDir>/tests/setup/globalSetup.ts',
  globalTeardown: '<rootDir>/tests/setup/globalTeardown.ts',
  setupFiles: ['<rootDir>/tests/setup/env.ts'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/database.ts'],
  testTimeout: 60000
};
