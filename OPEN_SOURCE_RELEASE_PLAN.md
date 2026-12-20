# Project Tracker - Open Source Release

## What It Is

A local project tracker. Works in your browser. Scans your directories. Shows your projects.

## What It's Not

- Not a cloud service
- Not production/enterprise software  
- Not for deployment to servers

## Ready for Public Release

This repository is ready to share publicly:

- ✅ Personal paths removed from fallback data
- ✅ Default directories set to empty (users add their own)
- ✅ Documentation complete (README, CONTRIBUTING, DEPLOYMENT, CHANGELOG)
- ✅ License included (Apache-2.0 since 2026-12-20, MIT before)
- ✅ .gitignore properly excludes user data files

## Using This Project

1. Clone the repo
2. Run `cd server && npm install && npm start`
3. Open `project-tracker.html` in your browser
4. Add your project directories via the UI

`npm start` builds the TypeScript source automatically before starting. The tool is fully functional for personal use with zero configuration beyond adding your own directories.
