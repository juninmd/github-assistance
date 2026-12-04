/** Lists every public repo of a user, following Link rel="next" pagination. */
export type GetPage = (url: string) => Promise<{ body: any; link: string | null }>;

export async function listUserRepos(user: string, get: GetPage): Promise<any[] | null> {
  let next: string | null = `https://api.github.com/users/${user}/repos?per_page=100`;
  const repos: any[] = [];
  while (next) {
    const { body, link } = await get(next);
    if (!Array.isArray(body)) return repos.length ? repos : null;
    repos.push(...body);
    next = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
  }
  return repos;
}
