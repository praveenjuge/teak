import { api } from "@teak/shared/appApi";
import { appPages, type PageQueryArgs, queryFactory } from "../appQueries";

/** How many connected apps a page of Settings shows. */
export const CONNECTIONS_PAGE_SIZE = 25;

/** Reads of the signed-in account, its plan and its settings. */
export const accountQueries = {
  authUser: queryFactory(api.auth.getAuthUser),
  currentUser: queryFactory(api.auth.getCurrentUser),
  cardCreation: queryFactory(api.auth.getCardCreationStatus),
  billing: queryFactory(api.billing.getBillingStatus),
  subscription: queryFactory(api.billing.getSubscriptionStatus),
  preferences: queryFactory(api.settings.preferences.getPreferences),
  apiKeys: queryFactory(api.apiKeys.listUserApiKeys),
  inboundEmail: queryFactory(api.inbound.settings.getMine),
  /** The apps connected to Teak, a page at a time. */
  connections: (
    args: PageQueryArgs<typeof api.workosConsents.listConnections>
  ) =>
    appPages(api.workosConsents.listConnections, args, CONNECTIONS_PAGE_SIZE),
};
