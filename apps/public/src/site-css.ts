export const siteCss = `
  :root { color-scheme: light; font: 16px/1.7 system-ui, sans-serif; color: #242921; background: #f9f8f3; }
  body { margin: 0 auto; padding: 0 1.25rem; max-width: 45rem; }
  a { color: #315646; text-underline-offset: .2em; }
  a:focus-visible { outline: 2px solid #315646; outline-offset: 4px; }
  .site-header { display: flex; justify-content: space-between; flex-wrap: wrap; gap: .5rem 2rem; padding: 1.2rem 0; border-bottom: 1px solid #d6dbd0; }
  .brand { text-decoration: none; font-family: Georgia, serif; font-size: 1.25rem; font-weight: 700; }
  nav { display: flex; gap: 1rem; }
  main { padding: 1.6rem 0 3rem; overflow-wrap: anywhere; }
  h1 { font-family: Georgia, serif; font-size: clamp(1.7rem, 5vw, 2.6rem); line-height: 1.3; margin: 0 0 1.5rem; }
  h2 { margin: .25rem 0; font-size: 1.25rem; }
  time, .permalink { font-size: .875rem; }
  time { color: #525d52; }
  .entry { padding: 1.1rem 0; border-bottom: 1px solid #d6dbd0; }
  .content pre { overflow: auto; padding: 1rem; background: #eeeee7; }
  .tags { list-style: none; display: flex; gap: 1rem; padding: 0; flex-wrap: wrap; }
  .next { display: inline-block; margin-top: 1rem; }
  footer { border-top: 1px solid #d6dbd0; padding: 1rem 0 2rem; font-size: .875rem; }
`
