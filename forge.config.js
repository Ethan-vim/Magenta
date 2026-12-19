module.exports = {
  packagerConfig: {
    name: 'Magenta',
    ignore: [/^\/tests/, /^\/docs/, /^\/test-results/, /^\/playwright-report/, /^\/\.claude/],
  },
  makers: [{ name: '@electron-forge/maker-zip' }],
};
