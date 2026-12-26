import { discover } from './discover';
import { post } from './http';
import type { OpenId, ProviderResponse } from './openid';

const FIVE_MINUTES_IN_MS = 300000; // milliseconds
const STEAM_LOGIN_URL = 'https://steamcommunity.com/openid/login';
const STEAM_CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/\d+$/;

// OpenID 2.0, section 10.1. A valid signature proves nothing about fields it does not cover.
const REQUIRED_SIGNED_FIELDS = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle'];

export type Provider = {
    endpoint?: string;
    version?: string;
};

type Nonce = `${string}Z${string}`;
type Nonces = Record<Nonce, Date>;

export class SteamOpenIdClient implements OpenId {
    private nonces: Nonces = {};

    async authenticate(identifier: string, returnUrl: string) {
        const providers = await discover(identifier);
        if (!providers || providers.length === 0) {
            throw new Error('No providers found for the given identifier. Identifier: ' + identifier);
        }

        return await this.chooseProvider(providers, returnUrl);
    }

    async validateResponse(responseUrl: string, returnUrl: string) {
        const assertionUrl = new URL(responseUrl.trim());
        this.checkParamsAreUnique(assertionUrl.searchParams);
        const params = Object.fromEntries(assertionUrl.searchParams.entries());

        this.checkReturnUrlsAreValid(assertionUrl, returnUrl);

        await this.checkParams(params);
        await this.checkNonce(params);

        return await this.verifyAssertion(params);
    }

    private chooseProvider = async (providers: Provider[], returnUrl: string): Promise<string> => {
        let providerIndex = -1;

        while (++providerIndex < providers.length) {
            const currentProvider = providers[providerIndex];
            const authUrl = await this.requestAuthentication(currentProvider, returnUrl);

            if (authUrl) {
                return authUrl;
            }
        }

        throw new Error('No usable providers found for the given identifier');
    };

    private async requestAuthentication(provider: Provider, returnUrl: string): Promise<string> {
        const params = {
            'openid.mode': 'checkid_setup',
            'openid.ns': 'http://specs.openid.net/auth/2.0',
            'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
            'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
            'openid.return_to': returnUrl,
        };

        if (!provider.endpoint) {
            throw new Error('No provider endpoint specified.');
        }

        return await this.buildUrl(provider.endpoint, params);
    }

    // Otherwise we could check one value and have Steam confirm the signature of another
    private checkParamsAreUnique(params: URLSearchParams): void {
        for (const key of params.keys()) {
            if (key.startsWith('openid.') && params.getAll(key).length > 1) {
                throw new Error(`Duplicated OpenID parameter: ${key}`);
            }
        }
    }

    private checkReturnUrlsAreValid(openIdReturnUrl: URL, clientReturnUrl: string): void {
        if (clientReturnUrl === '') {
            throw new Error('OpenId Client return url is empty.');
        }

        const openIdReturnTo = openIdReturnUrl.searchParams.get('openid.return_to');
        if (!openIdReturnTo) {
            throw new Error('openId.return_to query param is missing in the request URL.');
        }

        const parsedOpenIdReturnTo = new URL(openIdReturnTo);
        const parsedClientReturnUrl = new URL(clientReturnUrl);

        if (parsedClientReturnUrl.protocol !== parsedOpenIdReturnTo.protocol || // Verify scheme against original return URL
            parsedClientReturnUrl.host !== parsedOpenIdReturnTo.host || // Verify authority against original return URL
            parsedClientReturnUrl.pathname !== parsedOpenIdReturnTo.pathname) { // Verify path against current request URL
            throw new Error(
                `OpenID Client and OpenID return_to URLs do not match. Client URL: ${JSON.stringify(parsedClientReturnUrl)}, OpenID URL: ${JSON.stringify(parsedOpenIdReturnTo)}.`
            );
        }

        // Any query parameters that are present in the "openid.return_to" URL MUST also be present
        // with the same values in the URL of the HTTP request the RP received
        if (openIdReturnUrl.search &&
            parsedClientReturnUrl.search &&
            !openIdReturnUrl.search.includes(parsedClientReturnUrl.search)) { // verify if query params matches (may contain all without one)
            throw new Error('Query parameters in OpenID return_to and OpenID Client return URL do not match.');
        }
    }

    private removeOldNonces(): void {
        for (const nonce in this.nonces) {
            if (Math.abs(Date.now() - this.nonces[nonce].getTime()) > FIVE_MINUTES_IN_MS) {
                delete this.nonces[nonce];
            }
        }
    }

    private async checkNonce(params: Record<string, string>): Promise<void> {
        const nonce = params['openid.response_nonce'];
        if (!nonce) {
            throw new Error(`Missing response nonce. Request params: ${JSON.stringify(params)}`);
        }

        const nonceDate = nonce.trim().match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)(.*)$/)?.[1];
        if (!nonceDate || nonceDate.toString().includes('.')) { // "." indicates fractional settings that are prohibited
            throw new Error(
                `Response nonce has invalid date format or no date at all. Nonce: ${nonce}. Request params: ` + JSON.stringify(params)
            );
        }

        const date = new Date(nonceDate);

        const timestamp = date.getTime();
        if (isNaN(timestamp)) {
            throw new TypeError(
                `Response nonce could not been converted to timestamp. Nonce: ${nonce}. Date: ${nonceDate}. Timestamp: ${timestamp}. Request params: ` + JSON.stringify(params)
            );
        }

        // Remove old nonces from our store (nonces that are skewed more than 5 minutes)
        this.removeOldNonces();

        // Check if nonce is skewed by more than 5 minutes
        if (Math.abs(Date.now() - timestamp) > FIVE_MINUTES_IN_MS) {
            throw new Error(
                `Response nonce is skewed by more than 5 minutes. Nonce: ${nonce}. Date: ${date}. Timestamp: ${timestamp}. Request params: ` + JSON.stringify(params)
            );
        }

        // Check if nonce is replayed
        if (nonce in this.nonces) {
            throw new Error(
                `Response nonce has already been used (replayed). Nonce: ${nonce}. Date: ${date}. Timestamp: ${timestamp}. Request params: ` + JSON.stringify(params)
            );
        }

        // Store the nonce
        this.nonces[nonce] = date;
    }

    private async checkParams(params?: Record<string, string>): Promise<void> {
        if (params === undefined) {
            throw new Error('Assertion request is malformed. Empty params.');
        } else if (params['openid.mode'] === 'error') {
            throw new Error(params['openid.error'] as string);
        } else if (params['openid.mode'] === 'cancel') {
            throw new Error('Authentication cancelled.');
        }
    }

    private async verifyAssertion(params: Record<string, string>): Promise<ProviderResponse> {
        const claimedIdentifier = params['openid.claimed_id'];
        if (!claimedIdentifier) {
            throw new Error(
                `Could not obtain claimed identifier. Params: ${JSON.stringify(params)}`
            );
        }

        if (!params['openid.signed'] || !params['openid.sig']) {
            throw new Error('No signature in response.');
        }

        if (params['openid.mode'] !== 'id_res') {
            throw new Error('Unexpected openid.mode.');
        }

        if (params['openid.op_endpoint'] !== STEAM_LOGIN_URL) {
            throw new Error('Response does not come from Steam.');
        }

        if (!STEAM_CLAIMED_ID.test(claimedIdentifier)) {
            throw new Error('Claimed identifier is not a Steam ID.');
        }

        const signedFields = params['openid.signed'].split(',');
        for (const field of REQUIRED_SIGNED_FIELDS) {
            if (!signedFields.includes(field)) {
                throw new Error(`Response does not sign required field: ${field}`);
            }
        }

        await this.confirmSignature(params);

        return {
            authenticated: true,
            claimedIdentifier
        };
    }

    // OpenID 2.0, section 11.4.2: only the provider can tell whether it signed the response
    private async confirmSignature(params: Record<string, string>): Promise<void> {
        const openIdParams = Object.entries(params).filter(([key]) => key.startsWith('openid.'));
        const body = new URLSearchParams(openIdParams);
        body.set('openid.mode', 'check_authentication');

        const { data } = await post(STEAM_LOGIN_URL, body);
        if (!data.split('\n').includes('is_valid:true')) {
            throw new Error('Steam did not confirm the response signature.');
        }
    }

    private async buildUrl(theUrl: string, params: Record<string, string>): Promise<string> {
        const parsedUrl = new URL(theUrl);

        for (const key in params) {
            parsedUrl.searchParams.set(key, params[key]);
        }

        return parsedUrl.toString();
    }
}
