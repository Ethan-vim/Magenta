module.exports = {
  packagerConfig: {
    name: 'OpenPS',
    ignore: [/^\/tests/, /^\/docs/, /^\/test-results/, /^\/playwright-report/, /^\/\.claude/],
  },
  makers: [{ name: '@electron-forge/maker-zip' }],
};
