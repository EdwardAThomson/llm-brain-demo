// One flat config at the root, covering both workspaces (core spec §9 keeps
// app/ and web/ as siblings; there is no reason for two lint setups).

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        // Build output, dependencies, and everything that is not this
        // project's own source. `.fractal/` in particular carries vendored
        // bundles (an Obsidian plugin among them) that are nobody's code to
        // lint and drown a real report in hundreds of findings.
        ignores: ['**/dist/**', '**/node_modules/**', '.fractal/**', 'wiki/**', 'scratch/**'],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            // The API key must never reach the browser or a log (core spec §8),
            // and stray console output in request paths is how that happens.
            // The startup banner opts out explicitly at its call site.
            'no-console': 'error',
            eqeqeq: ['error', 'always'],
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
        },
    },
    {
        // Browser globals for the web workspace; Node globals for the app.
        files: ['web/**/*.{ts,tsx}'],
        languageOptions: {
            globals: {
                document: 'readonly',
                fetch: 'readonly',
                AbortController: 'readonly',
            },
        },
    },
    {
        files: ['app/**/*.ts'],
        languageOptions: {
            globals: {
                process: 'readonly',
                console: 'readonly',
            },
        },
    },
    {
        // scripts/ holds command-line tools, not request-path code. Their
        // progress output IS the interface -- a loader that says nothing while
        // it embeds a corpus looks hung -- so the no-console rule that protects
        // the server would only push identical writes through a wrapper here.
        files: ['scripts/**/*.ts'],
        languageOptions: {
            globals: {
                process: 'readonly',
                console: 'readonly',
            },
        },
        rules: {
            'no-console': 'off',
        },
    },
);
