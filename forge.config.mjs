import path from 'node:path';
const team = process.env.MARGIN_RELEASE_TEAM === '1';
if (
  team &&
  (!process.env.MARGIN_SIGN_IDENTITY?.startsWith('Developer ID Application: ') ||
    !process.env.MARGIN_NOTARY_PROFILE)
)
  throw Error(
    'A team build requires MARGIN_SIGN_IDENTITY and MARGIN_NOTARY_PROFILE from the release Mac Keychain.',
  );

const resources =
  /^\/(?:desktop(?:\/|$)|dist(?:\/|$)|server(?:\/|$)|starter(?:\/|$)|src(?:$|\/(?:anchor|markdown-blocks)\.mjs$)|node_modules(?:$|\/marked(?:\/|$))|package\.json$)/;
export default {
  packagerConfig: {
    name: 'Margin Studio',
    executableName: 'Margin Studio',
    appBundleId: 'io.github.benjaminmgross.marginstudio',
    extraResource: [path.resolve('build/notices')],
    icon: path.resolve('build/Margin.icns'),
    appCategoryType: 'public.app-category.productivity',
    asar: true,
    prune: false,
    ignore: (file) => !!file && !resources.test(file),
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Markdown document',
          CFBundleTypeExtensions: ['md', 'markdown', 'mdown'],
          CFBundleTypeRole: 'Editor',
          LSHandlerRank: 'Alternate',
        },
      ],
    },
    osxSign: team
      ? { identity: process.env.MARGIN_SIGN_IDENTITY }
      : {
          identity: '-',
          identityValidation: false,
          preAutoEntitlements: false,
          preEmbedProvisioningProfile: false,
          optionsForFile: () => ({ hardenedRuntime: false }),
        },
    ...(team ? { osxNotarize: { keychainProfile: process.env.MARGIN_NOTARY_PROFILE } } : {}),
  },
};
