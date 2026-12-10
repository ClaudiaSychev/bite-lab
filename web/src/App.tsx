import { Route, Routes } from 'react-router'
import AuthProvider from './auth/AuthProvider.tsx'
import RequireAuth from './auth/RequireAuth.tsx'
import Home from './routes/Home.tsx'
import Login from './routes/Login.tsx'
import PublicRecipe from './routes/PublicRecipe.tsx'
import ProfileSettings from './routes/ProfileSettings.tsx'
import PublishedRecipes from './routes/PublishedRecipes.tsx'
import RecipeEditor from './routes/RecipeEditor.tsx'
import Recipes from './routes/Recipes.tsx'
import Search from './routes/Search.tsx'
import Signup from './routes/Signup.tsx'
import SiteLayout from './SiteLayout.tsx'
import UserProfile from './routes/UserProfile.tsx'

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route element={<SiteLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/search" element={<Search />} />
          <Route path="/u/:username" element={<UserProfile />} />
          <Route path="/u/:username/:slug" element={<PublicRecipe />} />
          <Route element={<RequireAuth />}>
            <Route path="/recipes" element={<Recipes />} />
            <Route path="/published" element={<PublishedRecipes />} />
            <Route path="/recipes/:id" element={<RecipeEditor />} />
            <Route path="/settings/profile" element={<ProfileSettings />} />
          </Route>
        </Route>
      </Routes>
    </AuthProvider>
  )
}

export default App
