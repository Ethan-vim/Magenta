module.exports = {
  packagerConfig: {
    name: 'Magenta',
    ignore: [/^\/tests/, /^\/docs/, /^\/scripts/, /^\/test-results/, /^\/playwright-report/, /^\/\.claude/],
  },
  makers: [{ name: '@electron-forge/maker-zip' }],
};
