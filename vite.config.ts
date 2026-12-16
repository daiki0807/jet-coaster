import { defineConfig, type Plugin } from "vite";

function devIndexTransform(): Plugin {
  return {
    name: "dev-index-transform",
    apply: "serve",
    transformIndexHtml(html) {
      return html
        .replace('<link rel="stylesheet" href="./dist/app.css">', "")
        .replace(
          '<script type="module" src="./dist/app.js"></script>',
          '<script type="module" src="/src/main.ts"></script>'
        );
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [devIndexTransform()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: "src/main.ts",
      external: ["three", /^three\/addons\//],
      output: {
        format: "es",
        entryFileNames: "app.js",
        assetFileNames: (assetInfo) => {
          if (assetInfo.names?.some((n) => n.endsWith(".css"))) return "app.css";
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
});
