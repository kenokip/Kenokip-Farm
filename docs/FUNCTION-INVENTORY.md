# Cloud Functions inventory (from the code)

Generated with `node tools/region-audit.js --md` on 2026-12-20 on the development branch, including staff ID badges (161 functions). It shows what the code declares. What is actually deployed comes from `node tools/region-audit.js --project <id>`; see [REGION-REPORT.md](REGION-REPORT.md).

"default" means the code leaves the setting to the platform: 256 MB memory, 60 s timeout. Secrets is the number of Secret Manager secrets the function can read (names are in the code, never values).

| Function | Gen | Region | Kind | Trigger / schedule | Memory MB | Timeout s | Min | Max | Retry | Secrets |
|---|---|---|---|---|---|---|---|---|---|---|
| adminCancelOrder | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 7 |
| adminClearFinanceLock | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| adminGenerateCallExtension | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| adminListInstallOrders | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| adminMarkInstalled | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 7 |
| adminRecordRefund | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 7 |
| adminRevokeCallExtension | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| adminSetOrderFee | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 7 |
| adminUpdateOrderDetails | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| approvePayslips | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| approveReceiptSignoff | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| auditExpenseChanges | 2nd | us-central1 | firestore | expenses/{id} | default | default | 0 | default | no | 0 |
| auditFarmChanges | 2nd | us-central1 | firestore | farms/{farmId} | default | default | 0 | default | no | 0 |
| auditIncomeChanges | 2nd | us-central1 | firestore | incomes/{id} | default | default | 0 | default | no | 0 |
| auditReviewChanges | 2nd | us-central1 | firestore | performanceReviews/{id} | default | default | 0 | default | no | 0 |
| auditStaffProfileChanges | 2nd | us-central1 | firestore | staffProfiles/{uid} | default | default | 0 | default | no | 0 |
| backupHealthCheck | 2nd | us-central1 | schedule | 0 8 * * * | default | 120 | 0 | default | no | 2 |
| backupNow | 2nd | us-central1 | callable |  | 1024 | 300 | 0 | default | no | 0 |
| birthdayReminder | 2nd | us-central1 | schedule | 0 7 * * * | default | default | 0 | default | no | 0 |
| bootstrapFirstAdmin | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| c2bConfirmation | 2nd | us-central1 | https |  | default | default | 0 | default | no | 2 |
| c2bValidation | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| checkAccountBalance | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 16 |
| checkLicense | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| checkTransactionStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 16 |
| clearBirthdayLock | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| confirmPortalTotpEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| confirmTotpEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| createCardPaymentLink | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 1 |
| createRecoveryCodes | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| createSensorDevice | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| createStaffAccount | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| dailyExport | 2nd | us-central1 | schedule | 15 3 * * * | default | 120 | 0 | default | 2 | 0 |
| dailySummary | 2nd | us-central1 | schedule | 30 19 * * * | default | default | 0 | default | no | 2 |
| deleteApplication | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| deleteFinanceEntry | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| deleteJob | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| deletePayslip | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| deleteStaffAccount | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| editFinanceEntry | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| finishFinanceFingerprintEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| finishFinanceFingerprintUnlock | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| forceSignOut | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| generateDynamicQR | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 9 |
| getApplicationCv | 2nd | us-central1 | callable |  | 512 | default | 0 | default | no | 0 |
| getArchive | 2nd | us-central1 | callable |  | 512 | default | 0 | default | no | 0 |
| getBackup | 2nd | us-central1 | callable |  | 512 | default | 0 | default | no | 0 |
| getBankList | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 1 |
| getBirthdayGuardStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| getCallToken | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 3 |
| getFinanceGuardStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| getInstallOrder | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| getMfaStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| getMyDob | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| getTeamBirthdays | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| initiateBankPayout | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 3 |
| initiateDeposit | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 13 |
| initiateWithdrawal | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 16 |
| intasendCollectionWebhook | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| intasendSendMoneyWebhook | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| issueStaffBadges | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| listBackups | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| lockAccount | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| logAccess | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| markMessageRead | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| migrateMoneyRecords | 2nd | us-central1 | callable |  | 512 | 300 | 0 | default | no | 0 |
| migrateStaffDirectory | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| mpesaAccountBalanceResult | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| mpesaAccountBalanceTimeout | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| mpesaB2BResult | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| mpesaB2BTimeout | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| mpesaB2CResult | 2nd | us-central1 | https |  | default | default | 0 | default | no | 3 |
| mpesaB2CTimeout | 2nd | us-central1 | https |  | default | default | 0 | default | no | 3 |
| mpesaStkCallback | 2nd | us-central1 | https |  | default | default | 0 | default | no | 8 |
| mpesaTransactionStatusResult | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| mpesaTransactionStatusTimeout | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| notifyEggActivity | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| notifyHatch | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| onAccountEvent | 2nd | us-central1 | firestore | accountEvents/{id} | default | default | 0 | default | no | 2 |
| onDutyWrite | 2nd | us-central1 | firestore | duties/{id} | default | default | 0 | default | no | 0 |
| onLeaveRequest | 2nd | us-central1 | firestore | leaveRequests/{id} | default | default | 0 | default | no | 0 |
| payBankViaMpesa | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 16 |
| payOrderFee | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 13 |
| paySalaryViaMpesa | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 16 |
| preparePayslips | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| proposeFinanceEntry | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| pruneNotifications | 2nd | us-central1 | schedule | 15 3 * * * | default | default | 0 | default | no | 0 |
| publishPublicFarm | 2nd | us-central1 | firestore | farms/{farmId} | default | default | 0 | default | no | 0 |
| pushAppUpdate | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| quickUnlockFinancePortal | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| recordSalaryPayment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| registerPushToken | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| removeFinanceFingerprint | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| replyContact | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| reportSignInFailure | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| requestPasswordReset | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| requestReceiptSignoff | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| resendPayslipEmail | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| resetPortalTotp | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| resetTotp | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| restoreBackup | 2nd | us-central1 | callable |  | 2048 | 1800 | 0 | default | no | 0 |
| reviewFinanceEntry | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| revokeSensorDevice | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveArchive | 2nd | us-central1 | callable |  | 512 | 120 | 0 | default | no | 0 |
| saveBackupSettings | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveContactInfo | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveDepartments | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveEmployeeProfile | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveFarmProfile | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveJob | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| savePaymentSettings | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| savePayrollEmployee | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| savePayrollSettings | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| savePayslip | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveSecuritySettings | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| saveSummarySettings | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| sendAnnouncement | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| sendKudos | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| sendMessage | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| sendSummaryNow | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| sendTeamInvite | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| sendTestEmail | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| sensorIngest | 2nd | us-central1 | https |  | default | default | 0 | 3 | no | 0 |
| sensorWatchdog | 2nd | us-central1 | schedule | every 10 minutes | default | default | 0 | default | no | 0 |
| sensorWaterCheck | 2nd | us-central1 | schedule | 0 17 * * * | default | default | 0 | default | no | 0 |
| setApplicationStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| setBirthdayPin | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setContactStatus | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setFinancePin | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setFinancePortalPassword | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setMfaPolicy | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setOpeningBalance | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setOwnDob | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setPayoutPin | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setPermissions | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| setStaffDob | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| signReceipt | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 1 |
| skipReceiptSignoff | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| startFinanceFingerprintEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| startFinanceFingerprintUnlock | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| startPortalTotpEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| startTotpEnrollment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| submitApplication | 2nd | us-central1 | callable |  | 512 | default | 0 | default | no | 2 |
| submitContact | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 2 |
| submitInstallRequest | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| submitPayslips | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| undoSalaryPayment | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| unlockFinancePortal | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| updateMyContacts | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| updateOperationalInfo | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| updateOwnProfile | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| updateStaffAccount | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| verifyFinancePinReveal | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| verifyReceipt | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 1 |
| verifySignInMfa | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| verifyStaffBadge | 2nd | us-central1 | https |  | default | default | 0 | 5 | no | 0 |
| verifyTotpCode | 2nd | us-central1 | callable |  | default | default | 0 | default | no | 0 |
| voiceCallback | 2nd | us-central1 | https |  | default | default | 0 | default | no | 1 |
| weeklyBackup | 2nd | us-central1 | schedule | 40 2 * * 0 | 1024 | 540 | 0 | default | 2 | 2 |
| weeklyDigest | 2nd | us-central1 | schedule | 0 7 * * 1 | default | default | 0 | default | no | 0 |
| weeklySummary | 2nd | us-central1 | schedule | 20 7 * * 1 | default | default | 0 | default | no | 2 |
