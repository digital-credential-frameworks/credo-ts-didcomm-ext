import { defineProject, mergeConfig } from 'vitest/config'

import baseConfig from '../../vitest.config.base'

export default mergeConfig(
  baseConfig,
  defineProject({
    test: {
      name: 'presentation-exchange',
      root: __dirname,
      include: ['tests/**/*.test.ts'],
    },
  })
)
