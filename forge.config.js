module.exports = {
  packagerConfig: {
    name: 'OpenLR',
    ignore: [/^\/tests/, /^\/docs/, /^\/test-results/, /^\/playwright-report/, /^\/\.claude/],
  },
  makers: [{ name: '@electron-forge/maker-zip' }],
};
