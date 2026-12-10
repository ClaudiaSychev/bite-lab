import express from 'express'
import { authRouter, loadUser } from './auth.ts'
import { profileRouter } from './profile.ts'
import { legacyRecipeRouter, publicRouter } from './public.ts'
import { recipesRouter } from './recipes.ts'

export function createApp() {
  const app = express()
  app.use(express.json())
  app.use(loadUser)

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' })
  })

  app.use('/api/auth', authRouter)
  app.use('/api/auth/me', profileRouter)
  app.use('/api/recipes', recipesRouter)
  app.use('/api/public', publicRouter)
  app.use(legacyRecipeRouter)

  return app
}
