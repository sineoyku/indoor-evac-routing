module.exports = {
  preset: '@react-native/jest-preset',
  // react-native-* and @react-native-* packages ship untranspiled ES modules.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native[^/]*|@react-native[^/]*)/)',
  ],
  setupFiles: ['<rootDir>/jest.setup.js'],
};
