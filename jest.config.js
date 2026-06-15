// jest.config.js
module.exports = {
  testEnvironment: 'node',
  setupFiles: ['./jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '/test-helpers/'],
  collectCoverageFrom: [
    'controllers/**/*.js',
    'middleware/**/*.js',
    'utils/**/*.js',
    'src/errors/**/*.js',
    'src/validators/**/*.js',
    'config/**/*.js',
  ],
  coverageThreshold: {
    global: {
      lines: 70,
      statements: 70,
    },
  },
};
