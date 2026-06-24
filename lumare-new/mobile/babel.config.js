module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
    plugins: [
      [
        "module-resolver",
        {
          root: ["./src"],
          alias: {
            "@": "./src",
            "@api": "./src/lib/api.ts",
            "@theme": "./src/theme/index.ts",
          },
          extensions: [".ts", ".tsx", ".js", ".jsx"],
        },
      ],
      "react-native-reanimated/plugin",
    ],
  };
};
