export async function ensureTestOrganizer(repository, id = 'org-1') {
  if (await repository.findUserById(id)) return;
  await repository.insertUser({
    id,
    name: 'Test Organizer',
    email: `${id}@example.com`,
    role: 'organizer',
    passwordHash: 'test-password-hash',
  });
}
