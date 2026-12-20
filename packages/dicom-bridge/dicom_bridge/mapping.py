import datetime

from pydicom.dataset import Dataset
from pydicom.uid import generate_uid

from . import config
from .logging_setup import logger


def _birth_date(patient: dict) -> str:
    """The DICOM DA form of the patient's date of birth, or "" if unusable.

    Checked here rather than left to pydicom: handed a malformed DA, pydicom
    logs a warning that quotes the value, which would put a (mangled) birth
    date in the bridge log.
    """
    try:
        return datetime.date.fromisoformat(patient["dob"]).strftime("%Y%m%d")
    except (TypeError, ValueError):
        logger.warning(
            "PatientID %s has a malformed date of birth; sending it empty",
            patient["id"],
        )
        return ""


def patient_to_worklist_item(patient: dict) -> Dataset:
    dataset = Dataset()
    dataset.SpecificCharacterSet = "ISO_IR 100"
    dataset.PatientName = f"{patient['last_name']}^{patient['first_name']}"
    dataset.PatientID = str(patient["id"])
    dataset.PatientBirthDate = _birth_date(patient)
    dataset.PatientSex = patient["sex"]
    # Risk factors, preformatted by api-gateway from shared-labels (same line
    # as the report PDF's "Bilan vasculaire"). null means none is set: leave
    # the tag out rather than send an empty history.
    if patient.get("additional_patient_history"):
        dataset.AdditionalPatientHistory = patient["additional_patient_history"]
    dataset.AccessionNumber = patient["accession_number"]
    dataset.RequestedProcedureID = patient["accession_number"]
    # entropy_srcs keys the UID off the accession number so repeated queries
    # for the same exam (this bridge is pull-based, nothing is cached) keep
    # returning the same StudyInstanceUID rather than a new one per C-FIND.
    dataset.StudyInstanceUID = generate_uid(
        entropy_srcs=[patient["accession_number"]]
    )

    step = Dataset()
    step.ScheduledStationAETitle = config.STATION_AET
    step.ScheduledProcedureStepStartDate = patient["exam_date"].replace("-", "")
    step.ScheduledProcedureStepID = patient["accession_number"]
    step.Modality = "US"
    step.ScheduledProcedureStepDescription = "Echo Doppler Vasculaire"
    dataset.ScheduledProcedureStepSequence = [step]

    return dataset
