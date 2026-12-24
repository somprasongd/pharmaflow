import { defineConfig } from 'orval'

export default defineConfig({
  api: {
    input: '../api/openapi.yaml',
    output: {
      target: './src/api/api.gen.ts',
      mode: 'tags', // one file per module, like the server
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      override: { query: { version: 5 } },
    },
  },
})
