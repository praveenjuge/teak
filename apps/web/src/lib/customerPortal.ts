export async function triggerCustomerPortal(
  onCreatePortal: () => Promise<void>
) {
  await onCreatePortal();
}
