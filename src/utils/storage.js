// Preview builds do not ship DigitalOcean write credentials.
export const uploadToSpace = async () => {
  throw new Error('Minting is disabled');
};
