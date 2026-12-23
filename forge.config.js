module.exports = {
  packagerConfig: {
    name: 'Magenta',
    appBundleId: 'io.github.ethan-vim.magenta',
    icon: 'assets/icon', // .icns on a Mac, .ico on Windows
    ignore: [/^\/tests/, /^\/docs/, /^\/scripts/, /^\/installer/, /^\/assets/, /^\/test-results/, /^\/playwright-report/, /^\/\.claude/, /^\/\.github/],
    // Signed by nobody ('-'), as there is no Apple certificate: without any signature a downloaded app counts as damaged.
    // The hardened runtime is off, as it refuses Electron's own framework without a certificate.
    osxSign: { identity: '-', identityValidation: false, continueOnError: false, optionsForFile: () => ({ hardenedRuntime: false }) },
  },
  makers: [{ name: '@electron-forge/maker-zip' }],
};
