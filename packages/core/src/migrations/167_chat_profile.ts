// Pilot Message: the customer's photo from Meta next to the name (Messenger's and Instagram's profile_pic), and when
// Pilotix last asked Meta for them (the owner, 14 Dec 2026): a chat asks again once a day at most when the customer
// writes, so an old chat with no name gets it too. Only new columns: nothing changes in what is there.
export default `
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_photo TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS profile_asked_at TIMESTAMPTZ;
`;
